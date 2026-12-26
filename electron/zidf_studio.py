#!/usr/bin/env python3
"""ZIDF studio bridge used by Zaude's Multi-Shot panel (electron/multishot.cjs).

Subcommands:
  info    FILE                     JSON summary for the UI (no network)
  check   FILE --url URL           dependency report for the ComfyUI server (JSON)
  render  FILE --out DIR [...]     render every shot, edit, assemble; streams @@ZIDF@@ JSON events

The heavy lifting is the ZIDF reference implementation (timing_engine/zidf).
"""
from __future__ import annotations

import argparse
import collections
import json
import sys
import traceback
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

EVENT_PREFIX = "@@ZIDF@@"


def emit(event: str, **fields) -> None:
    print(EVENT_PREFIX + json.dumps({"event": event, **fields}, ensure_ascii=False), flush=True)


def _doc(path: str):
    from timing_engine.zidf.document import Document
    return Document.load(path)


def _issues(doc):
    from timing_engine.zidf.document import errors as errs
    issues = doc.validate()
    out = []
    for i in issues:
        out.append({"level": i.level, "where": getattr(i, "where", ""), "message": getattr(i, "message", str(i))})
    return issues, errs(issues), out


def _info_payload(doc, file_path: str) -> dict:
    issues, errs, issue_rows = _issues(doc)
    h = doc.header
    shots = doc.shots()
    tiers = []
    for name, t in doc.table("TIER").items():
        tiers.append({"name": name, "width": t.get("width"), "height": t.get("height"), "steps": t.get("steps")})
    try:
        default_tier = doc.tier(None).get("name")
    except Exception:
        default_tier = h.get("$TIER")
    scenes = collections.Counter(s["key"].split("/")[0] for s in shots if "/" in s.get("key", ""))
    qa = collections.Counter((s.get("QA") or {}).get("class") or "-" for s in shots)
    recorded = sum(1 for s in shots if s.get("TAKE"))
    chained = sum(1 for s in shots if (s.get("GEN") or {}).get("mode") == "continue")
    edits = sum(len(s.get("EDIT") or []) for s in shots)
    models = [{"role": m.get("role"), "file": m.get("canonical") or m.get("file")} for m in doc.table("MODEL").values()]
    try:
        from timing_engine.zidf.recast import visible_characters
    except Exception:
        visible_characters = None
    shot_chars = []
    if visible_characters:
        for s in shots:
            try:
                shot_chars.append(set(visible_characters(doc, s)))
            except Exception:
                shot_chars.append(set())
    characters = []
    for c in doc.tables.get("CHARACTER", []):
        slug = c.get("name")
        characters.append({
            "name": slug,
            "display_name": c.get("display_name"),
            "first_name": c.get("first_name"),
            "last_name": c.get("last_name"),
            "refmods": c.get("refmods") or {},
            "invariants": c.get("invariants") or [],
            "costumes": c.get("costumes") or {},
            "reference_image": c.get("reference_image") or None,
            "shot_count": sum(1 for s in shot_chars if slug in s) if shot_chars else sum(
                1 for s in shots if slug in (s.get("cast") or [])),
        })
    refmods_table = []
    for r in doc.tables.get("REFMOD", []):
        refmods_table.append({
            "name": r.get("name"), "display_name": r.get("display_name"), "file": r.get("file"),
            "status": r.get("status", "ok"), "sha256": r.get("sha256"),
            "embedded": bool(r.get("asset") and r.get("asset") in doc.assets),
            "notes": r.get("notes") or "",
        })
    info = {
        "ok": len(errs) == 0,
        "path": str(Path(file_path).resolve()),
        "name": Path(file_path).name,
        "project": h.get("$PROJECT"),
        "title": h.get("$TITLE") or h.get("$PROJECT"),
        "episode": h.get("$EPISODE"),
        "zidf_version": h.get("$ZIDFVER"),
        "fps": h.get("$FPS"),
        "aspect": h.get("$ASPECT"),
        "default_tier": default_tier,
        "tiers": tiers,
        "shots": len(shots),
        "recorded_takes": recorded,
        "chained": chained,
        "edit_ops": edits,
        "scenes": [{"name": k, "shots": v} for k, v in scenes.items()],
        "qa_classes": dict(qa),
        "models": models,
        "characters": characters,
        "refmods_table": refmods_table,
        "error_count": len(errs),
        "warning_count": len(issues) - len(errs),
        "issues": issue_rows[:60],
    }
    return info


def cmd_info(a) -> int:
    doc = _doc(a.file)
    print(json.dumps(_info_payload(doc, a.file), ensure_ascii=False), flush=True)
    return 0


def _check_json(doc, url: str, tier= None) -> dict:
    from timing_engine.zidf import deps as D
    rep = D.check(doc, url=url, tier=tier)
    nodes = rep.get("nodes") or {}
    bad_nodes = sorted(c for c, s in nodes.items() if s != "ok")
    refmods = collections.Counter(r.get("status") for r in rep.get("refmods") or [])
    return {
        "ok": bool(rep.get("ok")),
        "verified": bool(rep.get("verified")),
        "builder": rep.get("builder"),
        "models": rep.get("models"),
        "nodes_ok": len(nodes) - len(bad_nodes),
        "nodes_total": len(nodes),
        "nodes_missing": bad_nodes[:40],
        "refmods": dict(refmods),
    }


def cmd_check(a) -> int:
    doc = _doc(a.file)
    _, _, _ = _issues(doc)
    try:
        rep = _check_json(doc, a.url, a.tier)
        print(json.dumps(rep, ensure_ascii=False), flush=True)
        return 0 if rep["ok"] else 1
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": str(e)[:600]}, ensure_ascii=False), flush=True)
        return 1


def _model_names_from_check(rep: dict) -> dict:
    out = {}
    for m in rep.get("models") or []:
        if m.get("found") and m.get("status") in ("ok", "present_unverified"):
            out[m["role"]] = m["found"]
    return out


def _progress_emitter(tier: str):
    def progress(text: str) -> None:
        s = str(text)
        emit("line", text=s)
        if s.startswith("[") and "/" in s.split(" ", 1)[0]:
            try:
                head, rest = s.split("] ", 1)
                idx, total = head[1:].split("/")
                parts = rest.split(" ")
                key, mode = parts[0], parts[1] if len(parts) > 1 else ""
                fields = dict(p.split("=", 1) for p in parts[2:] if "=" in p)
                emit("job", index=int(idx), total=int(total), key=key, mode=mode,
                     seed=int(fields.get("seed", "0") or 0), tier=fields.get("tier", tier))
            except Exception:
                pass
    return progress


def cmd_render(a) -> int:
    from timing_engine.zidf import render as R
    from timing_engine.zidf.compile import plan

    doc = _doc(a.file)
    h = doc.header
    issues, errs, issue_rows = _issues(doc)
    try:
        tier = doc.tier(a.tier)["name"]
    except Exception as e:  # noqa: BLE001
        emit("error", stage="validate", message=str(e))
        return 2
    emit("doc", project=h.get("$PROJECT"), title=h.get("$TITLE") or h.get("$PROJECT"), episode=h.get("$EPISODE"),
         fps=h.get("$FPS"), tier=tier, out=str(Path(a.out).resolve()), shots=len(doc.shots()))
    if errs:
        emit("error", stage="validate", message=f"{len(errs)} validation error(s): {errs[0]}", issues=issue_rows[:20])
        return 2
    if a.dry_run:
        jobs = plan(doc, tier)
        emit("planned", total=len(jobs), keys=[j["key"] for j in jobs][:4000], dry_run=True)
        res = R.render(doc, a.out, tier=tier, dry_run=True)
        counts = dict(collections.Counter(r["status"] for r in res))
        emit("render_done", counts=counts, total=len(res), dry_run=True)
        emit("done", out=None, dry_run=True)
        return 0
    model_names = None
    if not a.skip_check:
        try:
            rep = _check_json(doc, a.url, tier)
        except Exception as e:  # noqa: BLE001
            emit("error", stage="check", message=f"Could not check the ComfyUI server at {a.url}: {e}")
            return 3
        emit("check", **rep)
        if not rep["ok"]:
            emit("error", stage="check", message="The ComfyUI server is missing dependencies for this .zidf (see Models/Nodes above), or pass Skip server check.")
            return 3
        # rebuild model_names map from the check report
        model_names = _model_names_from_check(rep)
    try:
        jobs = plan(doc, tier)
        emit("planned", total=len(jobs), keys=[j["key"] for j in jobs][:4000])
        progress = _progress_emitter(tier)

        res = R.render(doc, a.out, tier=tier, client=R.ComfyClient(a.url), dry_run=False,
                       edits=not a.no_edits, progress=progress, model_names=model_names)
        counts = dict(collections.Counter(r["status"] for r in res))
        emit("render_done", counts=counts, total=len(res))
    except Exception as e:  # noqa: BLE001
        emit("error", stage="render", message=str(e)[:1200], trace=traceback.format_exc()[-1800:])
        return 4
    out_mp4 = None
    if not a.no_assemble:
        base = Path(a.out) / tier
        target = base / f"{h.get('$PROJECT', 'episode')}_{tier}.mp4"
        emit("line", text=f"Assembling {target}")
        emit("assemble_start", out=str(target))
        try:
            result = R.assemble(doc, base, target)
            out_mp4 = result.get("out")
            emit("assembled", out=out_mp4, parts=result.get("parts"))
        except Exception as e:  # noqa: BLE001
            emit("error", stage="assemble", message=str(e)[:1200], trace=traceback.format_exc()[-1800:])
            return 5
    emit("done", out=out_mp4)
    return 0


def cmd_recast(a) -> int:
    from timing_engine.zidf.recast import recast_edits
    doc = _doc(a.file)
    edits = []
    if a.edits_file:
        try:
            data = json.loads(Path(a.edits_file).read_text(encoding="utf-8"))
        except Exception as e:  # noqa: BLE001
            print(json.dumps({"ok": False, "error": f"Could not read --edits-file: {e}"}, ensure_ascii=False), flush=True)
            return 1
        if not isinstance(data, list):
            print(json.dumps({"ok": False, "error": "--edits-file must contain a JSON list"}, ensure_ascii=False), flush=True)
            return 1
        edits.extend(data)
    for raw in a.edit or []:
        try:
            ed = json.loads(raw)
        except Exception as e:  # noqa: BLE001
            print(json.dumps({"ok": False, "error": f"Invalid --edit JSON: {e}"}, ensure_ascii=False), flush=True)
            return 1
        edits.append(ed)
    if not edits:
        print(json.dumps({"ok": False, "error": "No character edits supplied."}, ensure_ascii=False), flush=True)
        return 1
    out_path = Path(a.out).resolve()
    if out_path == Path(a.file).resolve():
        print(json.dumps({"ok": False, "error": "Refusing to overwrite the source .zidf; choose a new output path."}, ensure_ascii=False), flush=True)
        return 1
    try:
        newdoc, changed = recast_edits(doc, edits)
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": str(e)[:1200]}, ensure_ascii=False), flush=True)
        return 1
    issues = newdoc.validate()
    errs = [i for i in issues if i.level == "error"]
    issue_rows = [{"level": i.level, "where": i.where, "message": i.message} for i in issues]
    if errs:
        print(json.dumps({"ok": False, "error": f"{len(errs)} validation error(s) after recast: {errs[0]}",
                          "errors": issue_rows[:30]}, ensure_ascii=False), flush=True)
        return 1
    try:
        newdoc.save(out_path)
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": f"Could not write {out_path}: {e}"}, ensure_ascii=False), flush=True)
        return 1
    info = _info_payload(newdoc, str(out_path))
    print(json.dumps({
        "ok": True, "out": str(out_path), "changed": changed, "info": info,
        "warning_count": len(issues), "issues": issue_rows[:40],
    }, ensure_ascii=False), flush=True)
    return 0


def cmd_storyboard(a) -> int:
    from timing_engine.zidf import storyboard as SB
    if a.list:
        print(json.dumps(SB.list_storyboard(a.out, source_file=a.file), ensure_ascii=False), flush=True)
        return 0
    from timing_engine.zidf import render as R
    from timing_engine.zidf.compile import plan
    doc = _doc(a.file)
    issues, errs, issue_rows = _issues(doc)
    sb_dir = SB.storyboard_dir(a.out)
    try:
        preview, metas, settings = SB.prepare_storyboard_doc(
            doc, steps=int(a.steps), seconds=float(a.seconds), max_chars=int(a.max_chars))
    except Exception as e:  # noqa: BLE001
        emit("error", stage="prepare", message=str(e)[:1200], trace=traceback.format_exc()[-1200:])
        return 2
    h = doc.header
    emit("doc", project=h.get("$PROJECT"), title=h.get("$TITLE") or h.get("$PROJECT"), episode=h.get("$EPISODE"),
         fps=h.get("$FPS"), tier=SB.PREVIEW_TIER, storyboard=True, out=str(sb_dir.resolve()),
         shots=len(metas), settings=settings)
    if errs:
        emit("error", stage="validate", message=f"{len(errs)} validation error(s): {errs[0]}", issues=issue_rows[:20])
        return 2
    prev_errs = [i for i in preview.validate() if i.level == "error"]
    if prev_errs:
        emit("error", stage="prepare", message=f"storyboard preview invalid: {prev_errs[0]}")
        return 2
    if a.dry_run:
        jobs = plan(preview)
        emit("planned", total=len(jobs), keys=[j["key"] for j in jobs][:4000], dry_run=True)
        res = R.render(preview, sb_dir, tier=None, dry_run=True)
        counts = dict(collections.Counter(r["status"] for r in res))
        emit("render_done", counts=counts, total=len(res), dry_run=True)
        emit("done", out=None, dry_run=True)
        return 0
    model_names = None
    if not a.skip_check:
        try:
            rep = _check_json(preview, a.url, SB.PREVIEW_TIER)
        except Exception as e:  # noqa: BLE001
            emit("error", stage="check", message=f"Could not check the ComfyUI server at {a.url}: {e}")
            return 3
        emit("check", **rep)
        if not rep["ok"]:
            emit("error", stage="check", message="The ComfyUI server is missing dependencies for this .zidf (see Models/Nodes above), or pass Skip server check.")
            return 3
        model_names = _model_names_from_check(rep)
    try:
        jobs = plan(preview)
        emit("planned", total=len(jobs), keys=[j["key"] for j in jobs][:4000])
        res = R.render(preview, sb_dir, tier=None, client=R.ComfyClient(a.url), edits=False,
                       progress=_progress_emitter(SB.PREVIEW_TIER), model_names=model_names)
        counts = dict(collections.Counter(r["status"] for r in res))
        emit("render_done", counts=counts, total=len(res))
    except Exception as e:  # noqa: BLE001
        emit("error", stage="storyboard", message=str(e)[:1200], trace=traceback.format_exc()[-1800:])
        return 4
    try:
        frames_for_sheet = []
        for meta in metas:
            sc, sid = meta["scene"], meta["id"]
            take = sb_dir / SB.PREVIEW_TIER / "takes" / sc / f"{sid}.mp4"
            jpg = sb_dir / "frames" / sc / f"{sid}.jpg"
            SB.extract_first_frame(take, jpg)
            frames_for_sheet.append((f"{meta['order'] + 1:02d}  {meta['key']}  "
                                      f"{meta['original_seconds']}s -> {settings['duration']}s", jpg))
        cs = None
        if not a.no_contact_sheet:
            title = (f"{h.get('$TITLE') or h.get('$PROJECT')} - Storyboard ({len(metas)} shots, 576x320, "
                     f"{a.steps} steps, {settings['frames']}f {settings['duration']}s)")
            try:
                cs = SB.make_contact_sheet(frames_for_sheet, sb_dir / "contact_sheet.jpg", title=title,
                                           cols=int(a.cols or 4))
            except Exception:
                cs = None
        manifest = SB.manifest_for(sb_dir, source_file=a.file, doc=doc, metas=metas, settings=settings,
                                   results=res, contact_sheet=cs)
        mp = SB.write_manifest(sb_dir, manifest)
    except Exception as e:  # noqa: BLE001
        emit("error", stage="frames", message=str(e)[:1200], trace=traceback.format_exc()[-1800:])
        return 5
    emit("storyboard_done", count=len(metas), manifest=str(mp),
         contact_sheet=str(cs.resolve()) if cs else None, settings=settings)
    emit("done", out=str(cs.resolve()) if cs else str(sb_dir.resolve()))
    return 0


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="zidf_studio")
    sub = p.add_subparsers(dest="cmd", required=True)
    pi = sub.add_parser("info"); pi.add_argument("file")
    pc = sub.add_parser("check"); pc.add_argument("file"); pc.add_argument("--url", default="http://127.0.0.1:8189"); pc.add_argument("--tier")
    pr = sub.add_parser("render"); pr.add_argument("file"); pr.add_argument("--out", required=True)
    pr.add_argument("--url", default="http://127.0.0.1:8189"); pr.add_argument("--tier")
    pr.add_argument("--skip-check", action="store_true"); pr.add_argument("--no-edits", action="store_true")
    pr.add_argument("--no-assemble", action="store_true"); pr.add_argument("--dry-run", action="store_true")
    prec = sub.add_parser("recast"); prec.add_argument("file"); prec.add_argument("--out", required=True)
    prec.add_argument("--edit", action="append", default=[]); prec.add_argument("--edits-file")
    psb = sub.add_parser("storyboard"); psb.add_argument("file"); psb.add_argument("--out", required=True)
    psb.add_argument("--url", default="http://127.0.0.1:8189")
    psb.add_argument("--steps", type=int, default=4); psb.add_argument("--seconds", type=float, default=0.2)
    psb.add_argument("--max-chars", type=int, default=2500)
    psb.add_argument("--skip-check", action="store_true"); psb.add_argument("--dry-run", action="store_true")
    psb.add_argument("--list", action="store_true"); psb.add_argument("--no-contact-sheet", action="store_true")
    psb.add_argument("--cols", type=int, default=4)
    a = p.parse_args(argv)
    try:
        if a.cmd == "info":
            return cmd_info(a)
        if a.cmd == "check":
            return cmd_check(a)
        if a.cmd == "recast":
            return cmd_recast(a)
        if a.cmd == "storyboard":
            return cmd_storyboard(a)
        return cmd_render(a)
    except Exception as e:  # noqa: BLE001
        if a.cmd in ("render", "storyboard"):
            emit("error", stage="fatal", message=str(e)[:1200], trace=traceback.format_exc()[-1800:])
            return 9
        print(json.dumps({"ok": False, "error": str(e)[:800]}, ensure_ascii=False), flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
