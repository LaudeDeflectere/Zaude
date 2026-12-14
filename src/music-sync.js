import * as T from './timeline.js';

const $ = (id) => document.getElementById(id);

export function initMusicSync({ store, actions }) {
  const api = window.zaudeMusic;
  const dialog = $('music-sync-dialog');
  const status = $('music-sync-status');
  const results = $('music-sync-results');
  const card = $('music-sync-card');
  let busy = false;
  let downloaded = null;
  let lastRecognized = null;

  function videoClip() {
    const s = store.get();
    const selected = (s.selectedIds || []).map((id) => T.findClip(s.clips, id)).find((c) => c?.kind === 'video' && c.path)
      || T.findClip(s.clips, s.selected);
    if (selected?.kind === 'video' && selected.path) return selected;
    return T.clipAt(s.clips.filter((c) => c.kind === 'video' && c.path), s.playhead)
      || s.clips.find((c) => c.kind === 'video' && c.path);
  }

  function refresh() {
    const clip = videoClip();
    $('music-sync-video').textContent = clip ? `Video: ${clip.name} · ${clip.dur.toFixed(2)}s` : 'Select a video clip on the timeline.';
  }

  function setStatus(message) { status.textContent = message; }
  function setBusy(value) {
    busy = value;
    for (const id of ['music-sync-link', 'music-sync-identify', 'music-sync-spotify', 'music-sync-local', 'music-auto-sync']) {
      const el = $(id);
      if (el) el.disabled = value;
    }
    results.querySelectorAll('button').forEach((button) => { button.disabled = value; });
  }

  function renderMatchCard(info) {
    if (!card) return;
    if (!info || (!info.title && !info.spotifyUrl)) {
      card.hidden = true;
      card.replaceChildren();
      return;
    }
    card.replaceChildren();
    card.hidden = false;

    if (info.coverArt) {
      const img = document.createElement('img');
      img.src = info.coverArt;
      img.alt = info.title || 'Album cover';
      img.style.cssText = 'width:52px;height:52px;object-fit:cover;border-radius:6px;flex-shrink:0';
      card.append(img);
    }

    const meta = document.createElement('div');
    meta.style.cssText = 'flex:1;min-width:0;display:grid;gap:2px';
    const titleEl = document.createElement('div');
    titleEl.style.cssText = 'font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
    titleEl.textContent = info.artist ? `${info.artist} — ${info.title}` : (info.title || 'Spotify Match');
    meta.append(titleEl);

    const details = [
      info.album,
      info.year || (info.releaseDate ? info.releaseDate.slice(0, 4) : ''),
      info.durationSec ? `${Math.floor(info.durationSec / 60)}:${String(info.durationSec % 60).padStart(2, '0')}` : '',
      info.provider ? `via ${info.provider}` : '',
    ].filter(Boolean);
    if (details.length) {
      const sub = document.createElement('div');
      sub.className = 'muted';
      sub.style.fontSize = '12px';
      sub.textContent = details.join(' · ');
      meta.append(sub);
    }
    card.append(meta);

    const links = document.createElement('div');
    links.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;flex-shrink:0';
    if (info.spotifyUrl && api?.openExternal) {
      const spBtn = document.createElement('button');
      spBtn.type = 'button';
      spBtn.textContent = 'Open in Spotify';
      spBtn.title = info.spotifyUrl;
      spBtn.addEventListener('click', () => { api.openExternal(info.spotifyUrl); });
      links.append(spBtn);
    }
    if (info.shazamUrl && api?.openExternal) {
      const shBtn = document.createElement('button');
      shBtn.type = 'button';
      shBtn.textContent = 'Shazam';
      shBtn.title = info.shazamUrl;
      shBtn.addEventListener('click', () => { api.openExternal(info.shazamUrl); });
      links.append(shBtn);
    }
    if (links.childNodes.length) card.append(links);
  }

  async function alignAndPlaceFile(file, { quiet = false, roomVolumePct = null, sampleSec = null } = {}) {
    const clip = videoClip();
    if (!clip) { setStatus('Select a video clip on the timeline first.'); return false; }
    downloaded = file;
    $('music-sync-manual').hidden = false;
    setStatus(`Comparing ${file.name} with the room recording…`);
    const alignOpts = { startSec: clip.srcIn || 0, durationSec: clip.dur };
    if (sampleSec != null && Number.isFinite(Number(sampleSec)) && Number(sampleSec) >= 0) {
      alignOpts.sampleSec = Number(sampleSec);
    }
    const match = await api.align(clip.path, file.path, alignOpts);
    if (!match?.ok) {
      if (!quiet) setStatus(`${match?.error || 'Automatic alignment failed.'} The track is loaded; you can place it manually below.`);
      return false;
    }
    const pct = roomVolumePct !== null ? roomVolumePct : Number($('music-sync-room').value);
    const placed = actions.placeSyncedMusic({
      videoId: clip.id, path: file.path, name: file.name, sourceDuration: file.dur,
      offsetSec: match.offsetSec, roomVolume: pct / 100, clipRelative: true,
      activeStartSec: match.activeStartSec, activeEndSec: match.activeEndSec, earlyEnd: Boolean(match.earlyEnd),
    });
    if (!placed) { setStatus('Could not place the music. Check the selected video and its speed.'); return false; }
    $('music-sync-offset').value = match.offsetSec;
    const trimNote = match.earlyEnd ? ` Trimmed early ending at ${match.activeEndSec.toFixed(1)}s.` : '';
    setStatus(`Synced ${file.name} at ${match.offsetSec.toFixed(2)}s (match ${(match.score * 100).toFixed(0)}%).${trimNote} Room sound lowered to ${pct}%. Listen before export.`);
    return true;
  }

  async function syncUrl(url, { quiet = false, roomVolumePct = null, sampleSec = null } = {}) {
    const clip = videoClip();
    if (!clip) { setStatus('Select a video clip on the timeline first.'); return false; }
    setStatus('Downloading clean audio with yt-dlp…');
    const file = await api.download(url);
    if (!file?.ok) { if (!quiet) setStatus(file?.error || 'Download failed.'); return false; }
    return alignAndPlaceFile(file, { quiet, roomVolumePct, sampleSec });
  }

  function showCandidates(candidates) {
    results.replaceChildren();
    candidates.forEach((item) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = `${item.title}${item.channel ? ` — ${item.channel}` : ''}${item.duration ? ` (${Math.floor(item.duration / 60)}:${String(item.duration % 60).padStart(2, '0')})` : ''}`;
      button.title = item.url;
      button.addEventListener('click', async () => {
        if (busy) return;
        setBusy(true);
        try { $('music-sync-url').value = item.url; await syncUrl(item.url); }
        catch (e) { setStatus(e.message || String(e)); }
        finally { setBusy(false); }
      });
      results.append(button);
    });
  }

  async function runSpotifyLookup(input) {
    if (!api?.checkSpotify) return setStatus('Spotify lookup is available in the desktop app.');
    setStatus('Checking Spotify metadata…');
    const res = await api.checkSpotify(input);
    if (!res?.ok) return setStatus(res?.error || 'Could not look up track on Spotify.');

    const track = res.track || {};
    const merged = {
      ...(lastRecognized || {}),
      title: track.title || lastRecognized?.title || input.query || '',
      artist: track.artist || lastRecognized?.artist || '',
      album: track.album || lastRecognized?.album || '',
      year: (track.releaseDate || '').slice(0, 4) || lastRecognized?.year || '',
      durationSec: track.durationSec || null,
      coverArt: track.coverArt || lastRecognized?.coverArt || '',
      spotifyUrl: res.spotifyUrl || track.spotifyUrl || lastRecognized?.spotifyUrl || '',
      shazamUrl: lastRecognized?.shazamUrl || '',
      provider: res.source === 'spotify-api' ? 'Spotify API' : (res.source === 'spotify-oembed' ? 'Spotify' : (lastRecognized?.provider || 'Spotify')),
    };
    renderMatchCard(merged);

    if (track.title) {
      const label = track.artist ? `${track.artist} — ${track.title}` : track.title;
      $('music-sync-match').textContent = `Spotify match: ${label}`;
      setStatus(`Found "${label}" on Spotify. Searching YouTube for clean audio to align (Spotify streams cannot be downloaded directly)…`);
      const found = await api.search(label);
      if (found?.ok && found.results?.length) {
        showCandidates(found.results);
        setStatus(`Found "${label}" on Spotify. Pick a YouTube match above to sync, open in Spotify, or import your own local audio file.`);
      } else {
        setStatus(`Found "${label}" on Spotify. Open it in Spotify, paste a YouTube link, or import a local audio file to sync.`);
      }
    } else {
      setStatus(res.note || 'Ready to open in Spotify.');
    }
  }

  $('music-sync-open')?.addEventListener('click', () => {
    refresh();
    dialog.hidden = false;
    if (!api) setStatus('Music Sync is available in the desktop app.');
  });
  $('music-sync-close')?.addEventListener('click', () => { dialog.hidden = true; });
  dialog?.addEventListener('click', (event) => { if (event.target === dialog) dialog.hidden = true; });
  $('music-sync-room')?.addEventListener('input', (event) => { $('music-sync-room-label').textContent = `${event.target.value}%`; });

  $('music-sync-link')?.addEventListener('click', async () => {
    if (busy || !api) return;
    const raw = $('music-sync-url').value.trim();
    if (/open\.spotify\.com\/|spotify:track:/i.test(raw)) {
      setBusy(true);
      try { await runSpotifyLookup({ url: raw }); }
      catch (e) { setStatus(e.message || String(e)); }
      finally { setBusy(false); }
      return;
    }
    setBusy(true);
    try { await syncUrl(raw); }
    catch (e) { setStatus(e.message || String(e)); }
    finally { setBusy(false); }
  });

  $('music-sync-spotify')?.addEventListener('click', async () => {
    if (busy || !api) return;
    const raw = $('music-sync-url').value.trim();
    const isSpotifyLink = /open\.spotify\.com\/|spotify:track:/i.test(raw);
    const input = isSpotifyLink
      ? { url: raw }
      : (raw && !/^https?:\/\//i.test(raw)
        ? { query: raw }
        : (lastRecognized
          ? { query: `${lastRecognized.artist} ${lastRecognized.title}`.trim(), isrc: lastRecognized.isrc || '', url: lastRecognized.spotifyUrl || '' }
          : { query: raw }));
    setBusy(true);
    try { await runSpotifyLookup(input); }
    catch (e) { setStatus(e.message || String(e)); }
    finally { setBusy(false); }
  });

  $('music-sync-local')?.addEventListener('click', async () => {
    if (busy || !api?.pickLocalAudio) return;
    const clip = videoClip();
    if (!clip) return setStatus('Select a video clip on the timeline first.');
    setBusy(true);
    try {
      const picked = await api.pickLocalAudio();
      if (!picked?.ok) {
        if (!picked?.canceled) setStatus(picked?.error || 'Could not open audio file.');
        return;
      }
      await alignAndPlaceFile(picked);
    } catch (e) { setStatus(e.message || String(e)); }
    finally { setBusy(false); }
  });

  async function identifyAndSync({ roomVolumePct = null, oneClickBtn = null } = {}) {
    if (busy || !api) return;
    const clip = videoClip();
    if (!clip) {
      refresh();
      dialog.hidden = false;
      return setStatus('Select a video clip on the timeline first.');
    }
    const origLabel = oneClickBtn ? oneClickBtn.textContent : null;
    const setBtn = (label) => { if (oneClickBtn) oneClickBtn.textContent = label; };
    if (roomVolumePct !== null) {
      $('music-sync-room').value = String(roomVolumePct);
      $('music-sync-room-label').textContent = `${roomVolumePct}%`;
    }
    setBusy(true);
    try {
      setBtn('⏳ Shazam…');
      setStatus('Shazam is listening to the clearest music sections of the selected video…');
      const s = store.get();
      const phRel = Number(s.playhead) - Number(clip.start || 0);
      const recOpts = { startSec: clip.srcIn || 0, durationSec: clip.dur };
      if (Number.isFinite(phRel) && phRel >= 3 && phRel < Number(clip.dur) - 4) {
        recOpts.focusSec = phRel;
      }
      const song = await api.recognize(clip.path, recOpts);
      if (!song?.ok) {
        if (oneClickBtn) { refresh(); dialog.hidden = false; }
        return setStatus(song?.error || 'No song identified.');
      }
      lastRecognized = song;
      const sampleRelSec = Number.isFinite(Number(song.sampleStart))
        ? Math.max(0, Number(song.sampleStart) - (Number(clip.srcIn) || 0))
        : null;
      $('music-sync-match').textContent = `Identified (${song.provider || 'shazam'}): ${song.artist} — ${song.title}`;
      renderMatchCard(song);

      // Enrich with Spotify official metadata when available
      if (api.checkSpotify) {
        api.checkSpotify({
          query: `${song.artist} ${song.title}`.trim(),
          isrc: song.isrc || '',
          url: song.spotifyUrl || '',
        }).then((sp) => {
          if (sp?.ok && (sp.track || sp.spotifyUrl)) {
            renderMatchCard({
              ...song,
              album: sp.track?.album || song.album,
              coverArt: sp.track?.coverArt || song.coverArt,
              durationSec: sp.track?.durationSec || null,
              spotifyUrl: sp.spotifyUrl || song.spotifyUrl,
            });
          }
        }).catch(() => {});
      }

      setBtn('⏳ Searching…');
      setStatus(`Found "${song.artist} — ${song.title}". Searching YouTube for clean audio…`);
      const found = await api.search(`${song.artist} ${song.title}`);
      if (!found?.ok || !found.results?.length) {
        if (oneClickBtn) { refresh(); dialog.hidden = false; }
        return setStatus(found?.error || 'No matching YouTube audio found. Paste a link or import a local audio file.');
      }
      showCandidates(found.results);
      // Try up to 5 candidates; overlap-weighted + sample-anchored alignment rejects wrong covers/remixes.
      for (const candidate of found.results.slice(0, 5)) {
        setBtn('⏳ Syncing…');
        setStatus(`Trying ${candidate.title}…`);
        if (await syncUrl(candidate.url, { quiet: true, roomVolumePct, sampleSec: sampleRelSec })) {
          setBtn('✓ Synced 10%');
          if (oneClickBtn) setTimeout(() => { oneClickBtn.textContent = origLabel; }, 2500);
          return;
        }
      }
      if (oneClickBtn) { refresh(); dialog.hidden = false; }
      setStatus('I found the song but could not align the first results confidently. Pick the right version above, paste a link, or import a local audio file.');
    } catch (e) {
      if (oneClickBtn) { refresh(); dialog.hidden = false; }
      setStatus(e.message || String(e));
    } finally {
      setBusy(false);
      if (oneClickBtn && oneClickBtn.textContent !== '✓ Synced 10%') oneClickBtn.textContent = origLabel;
    }
  }

  $('music-sync-identify')?.addEventListener('click', () => { identifyAndSync(); });
  $('music-auto-sync')?.addEventListener('click', (event) => {
    refresh();
    identifyAndSync({ roomVolumePct: 10, oneClickBtn: event.currentTarget });
  });

  $('music-sync-place')?.addEventListener('click', () => {
    const clip = videoClip();
    if (!clip || !downloaded) return setStatus('Load or download a track and select a video first.');
    const placed = actions.placeSyncedMusic({
      videoId: clip.id, path: downloaded.path, name: downloaded.name,
      sourceDuration: downloaded.dur, offsetSec: Number($('music-sync-offset').value),
      roomVolume: Number($('music-sync-room').value) / 100, clipRelative: true,
    });
    if (placed) setStatus(`Placed ${downloaded.name} at the manual offset. Listen and adjust the clip before export.`);
  });
}
