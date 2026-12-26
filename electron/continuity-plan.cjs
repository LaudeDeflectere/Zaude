'use strict';

// One continuous scene, one speaker per shot. Continuation frames or reference
// images must be supplied by the renderer. A prompt alone cannot bind identity.
const FPS = 24;

function field(value, name, limit) {
  if (typeof value !== 'string' || !value.trim() || /[<>\p{Cc}]/u.test(value)) {
    throw new TypeError(`${name} must be a nonempty single line without markup`);
  }
  if (value.length > limit) throw new RangeError(`${name} exceeds ${limit} characters`);
  return value.trim();
}

function list(value, name, min, max) {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw new RangeError(`${name} requires ${min} to ${max} entries`);
  }
  return Array.from(value);
}

function position(i, count) {
  if (i === 0) return 'screen left';
  if (i === count - 1) return 'screen right';
  return count === 3 ? 'screen center' : `position ${i + 1} from screen left`;
}

function planContinuity(input) {
  const scene = field(input?.scene, 'scene', 500);
  const known = new Set();
  const characters = list(input.characters, 'characters', 2, 8).map((person, i) => {
    const id = field(person?.id, `characters[${i}].id`, 48);
    const appearance = field(person.appearance, `characters[${i}].appearance`, 240);
    const key = id.normalize('NFKC').toLowerCase();
    if (known.has(key)) throw new TypeError(`Duplicate character ID: ${id}`);
    known.add(key);
    return { id, appearance };
  });

  const ids = characters.map(person => person.id);
  const order = [...ids];
  const states = new Map();
  const mode = input.movement ?? 'forest';
  if (typeof mode !== 'string' || !Object.hasOwn(movement, mode)) throw new Error('Unknown movement');
  const [blocking, camera, action] = movement[mode];
  let cursor = 0;
  const shots = list(input.turns, 'turns', 1, 120).map((turn, index) => {
    const speaker = field(turn?.speaker, `turns[${index}].speaker`, 48);
    const speakerIndex = order.indexOf(speaker);
    if (speakerIndex < 0) throw new TypeError(`Unknown speaker: ${speaker}`);
    const text = field(turn.text, `turns[${index}].text`, 300);
    if (!/[\p{L}\p{N}]/u.test(text)) throw new TypeError('Dialogue requires spoken words');
    const { seconds } = turn;
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 5) {
      throw new RangeError(`turns[${index}].seconds must be an integer from 1 to 5`);
    }
    const startOrder = [...order];
    const listeners = order.filter(id => id !== speaker);
    const cast = order.map((id,i) =>
      `${position(i, order.length)}: ${id} (${characters.find(c=>c.id===id).appearance})`).join('; ');
    const event=turn.event;
    const state=Array.from(states,([id,s])=>id+' '+s).join('. ');
    let beat='';
    if(event != null) {
      if(!order.includes(event.actor)||!['gesture','power','cross','teleport'].includes(event.kind))
        throw new Error('An event requires a cast actor and a supported kind');
      if(typeof event.description!=='string'||!event.description.trim()||event.description.length>220||/[<>\p{Cc}]/u.test(event.description))
        throw new Error('Supply one short event description');
      const relocates=['cross','teleport'].includes(event.kind);
      if(relocates) {
        if(!Number.isInteger(event.toSlot)||event.toSlot<1||event.toSlot>order.length) throw new Error('Specify a valid one-based destination slot');
        order.splice(order.indexOf(event.actor),1);
        order.splice(event.toSlot-1,0,event.actor);
      } else if(event.toSlot!==undefined) throw new Error('Only crossing or explicit teleportation changes slots');
      beat=' '+event.actor+' '+event.description+'.';
      if(event.kind==='cross')beat+=' Show every step of the crossing, keeping everyone visible.';
      if(event.kind==='teleport')beat+=' Only '+event.actor+' teleports once as scripted.';
      if(relocates)beat+=' Finish left to right: '+order.join(', ')+'.';
      if(event.after!==undefined) {
        if(typeof event.after!=='string'||event.after.length>180||/[<>\p{Cc}]/u.test(event.after))throw new Error('Invalid carry-over state');
        if(event.after.trim())states.set(event.actor,event.after.trim());else states.delete(event.actor);
      }
    }
    const moves = ['cross','teleport'].includes(event?.kind);
    const still = mode==='sit'||mode==='stand';
    const continuity = moves ? 'until the scripted change.' : 'with fixed spacing and screen order.';
    const background = mode==='forest' ? 'Trees pass smoothly behind them.' : still ? 'Background landmarks stay fixed.' : 'The surroundings pass smoothly behind them.';
    const limit = event?.kind==='teleport' ? 'No cuts.' : moves ? 'No cuts or teleportation.' : 'No cuts, position swaps or teleportation.';
    const prompt = [
      'summary:\n[reference generation] ' + scene,
      `Exactly ${order.length} adults ${blocking}. Left to right, ${cast}.`,
      `One continuous waist-up ${still?'':'tracking '}shot. ${camera} Keep every face fully visible.`,
      `${action} ${continuity} Preserve faces, clothing, voices and light. ${background} ${limit}${state?' Initial state: '+state+'.':''}${beat}`,
      `${listeners.join(' and ')} ${listeners.length === 1 ? 'listens' : 'listen'} silently with lips closed.`,
      `Only ${speaker}${moves?' initially':''} at ${position(speakerIndex, ids.length)} speaks, then closes their mouth. <d>[English] ${text}</d>`,
    ].join(' ');
    const startFrame = cursor;
    cursor += seconds * FPS;
    // The extra H3 boundary frame is excluded from the playback interval.
    return {
      index, startFrame, endFrameExclusive: cursor, frames: seconds * FPS + 1,
      seconds, speaker, text, listeners, prompt, startOrder, endOrder: [...order], endState: Object.fromEntries(states),
    };
  });

  return { scene, characters, fps: FPS, totalSeconds: cursor / FPS, totalFrames: cursor, shots };
}

const movement = {
  forest: ['walk side by side down a forest path toward the camera', 'The camera glides backward at their walking speed.', 'They walk naturally at a steady pace'],
  walk: ['walk side by side toward the camera', 'The camera glides backward at their walking speed.', 'They walk naturally at a steady pace'],
  stand: ['stand together', 'The camera stays fixed.', 'They remain standing'],
  sit: ['sit together', 'The camera stays fixed.', 'They remain seated'],
  run: ['jog side by side toward the camera', 'The camera tracks backward at their pace.', 'They jog with alternating footfalls'],
};

function parseLines(script) {
  if (typeof script !== 'string') throw new TypeError('Expected dialogue lines');
  return script.split(/\r?\n/).filter(s=>s.trim()).map((line,i)=>{
    const m=/^\s*\[([1-5])s\]\s*([^:]+):\s*(.+)$/u.exec(line);
    if (!m) throw new Error('Expected [3s] Name: words on dialogue line '+(i+1));
    return {speaker:m[2].trim(),text:m[3].trim(),seconds:Number(m[1])};
  });
}
function scenePlan(input) {
  if ((input.script != null) === (input.turns != null)) throw new Error('Supply either script or turns');
  const turns=input.turns ?? parseLines(input.script);
  const plan=planContinuity({...input,turns});
  const mode=input.movement ?? 'forest';
  const warnings = [];
  if (plan.characters.length > 3) warnings.push('More than three faces may not fit the tested composition.');
  if (plan.totalSeconds > 30) warnings.push('Review identity and motion after every 30 seconds.');
  if (mode !== 'forest') warnings.push('This movement has no 30-second forest benchmark.');

  for(const shot of plan.shots) {
    const count = shot.text.split(/\s+/u).length;
    if (count > 3 * shot.seconds) warnings.push('Turn '+(shot.index+1)+' exceeds three words per second. Split it or allow more time.');
    if (turns[shot.index].event) warnings.push('Inspect turn '+(shot.index+1)+' before using its planned end state.');
    shot.renderMode=shot.index?'continue_latent':'generate';
    shot.contextFrames=shot.index?5:0;
    shot.playbackFrames=shot.endFrameExclusive-shot.startFrame;
    // The simple boundary count is not the native H3 sampler length.
    delete shot.frames;
    shot.previousShotIndex=shot.index ? shot.index - 1 : null;
    shot.prompt=shot.prompt.replace('[reference generation]',shot.index?'[video continuation]':'[reference generation]');
  }
  return {...plan,movement:mode,warnings,advisory:'Planning only. Feed the prior latent into each continuation. Inspect actual frame counts, remove context overlap and verify speech, seams and blocking before accepting a shot.'};
}
module.exports={planContinuity,scenePlan};
