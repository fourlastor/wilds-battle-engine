// The "Animations" page: drop a move animation's GIFs and watch them on the battle screen, in
// every matchup of a single and a double battle, the way the game plays them.
//
// The battle screen comes from a pack in public/animation-preview/, recorded from the game with
// the animation hidden: per matchup, the frames of the attacker at rest, sliding to where the
// animation expects it, holding there and sliding back, and where the game puts the animation.
import { decompressFrames, parseGIF } from 'gifuct-js';
import type { ParsedFrame, ParsedGif } from 'gifuct-js';
import { brand, clear, h, icon } from './dom.ts';

export interface AnimationPreviewOptions {
  /** Where the way back leads, for its label. */
  backLabel: string;
  onClose(): void;
}

type Side = 'player' | 'foe';

/** [frame index in the strip, milliseconds]. */
type Step = [number, number];

interface Matchup {
  id: string;
  label: string;
  battle: 'single' | 'double';
  attacker: Side;
  /** Where the 256x144 animation canvas goes on the screen. */
  canvas: { x: number; y: number };
  frames: number;
  rest: number;
  hold: number;
  slideIn: Step[];
  slideOut: Step[];
}

interface Pack {
  screen: { width: number; height: number };
  matchups: Matchup[];
}

interface LoadedMatchup extends Matchup {
  strip: HTMLImageElement;
}

interface Animation {
  name: string;
  width: number;
  height: number;
  frames: { image: HTMLCanvasElement; ms: number }[];
  /** Why the animation can't be shown, if it can't. */
  error: string | null;
  warnings: string[];
}

const SIDES: { side: Side; title: string; file: string }[] = [
  { side: 'player', title: 'The player’s side attacking', file: 'Name_1.gif' },
  { side: 'foe', title: 'The foe’s side attacking', file: 'Name_2.gif' },
];

const ZOOMS = [1, 2, 4, 8] as const;
const ZOOM_KEY = 'move-lab:animation-preview:zoom';
/** How long the attacker stays at rest before and after the move, in the preview. */
const REST_MS = 600;
/** The game never waits less than this between frames (a GIF delay of 0 included). */
const MIN_DELAY_MS = 20;
/** Animations are drawn on the Game Boy's 160x144 screen, or on a 256x144 one with the same layout centred. */
const NARROW = 160;
const WIDE = 256;
const HEIGHT = 144;

function loadZoom(): number {
  try {
    const stored = Number(localStorage.getItem(ZOOM_KEY));
    return (ZOOMS as readonly number[]).includes(stored) ? stored : 2;
  } catch {
    return 2;
  }
}

function saveZoom(zoom: number): void {
  try {
    localStorage.setItem(ZOOM_KEY, String(zoom));
  } catch {
    // Private mode or full storage: the zoom just isn't remembered.
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Could not load ${url}`));
    image.src = url;
  });
}

async function loadPack(): Promise<{ pack: Pack; matchups: LoadedMatchup[] }> {
  const base = 'animation-preview/';
  const response = await fetch(`${base}matchups.json`);
  if (!response.ok) throw new Error('The battle screen pack is missing.');
  const pack = (await response.json()) as Pack;
  const matchups = await Promise.all(
    pack.matchups.map(async (matchup) => ({ ...matchup, strip: await loadImage(`${base}${matchup.id}.png`) })),
  );
  return { pack, matchups };
}

/**
 * The views of a field move (weather, hazards...): it aims at no one, so the game draws it on
 * the screen as it is, and nobody slides. One view per Pokémon that can use it.
 */
const FIELD_VIEWS: [string, string][] = [
  ['single-player', 'Single battle: the player uses it'],
  ['single-foe', 'Single battle: the foe uses it'],
  ['double-player-left-foe-left', 'Double battle: player left uses it'],
  ['double-player-right-foe-left', 'Double battle: player right uses it'],
  ['double-foe-left-player-left', 'Double battle: foe left uses it'],
  ['double-foe-right-player-left', 'Double battle: foe right uses it'],
];

function fieldViews(matchups: LoadedMatchup[]): LoadedMatchup[] {
  return FIELD_VIEWS.flatMap(([id, label]) => {
    const source = matchups.find((matchup) => matchup.id === id);
    if (!source) return [];
    return [{ ...source, id: `field-${id}`, label, canvas: { x: 0, y: 0 }, hold: source.rest, slideIn: [], slideOut: [] }];
  });
}

function canvas(width: number, height: number): HTMLCanvasElement {
  const element = document.createElement('canvas');
  element.width = width;
  element.height = height;
  return element;
}

function context(element: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = element.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  return ctx;
}

/** Plays the GIF's frames into whole pictures, honouring how each frame is cleared. */
function decodeGif(name: string, data: ArrayBuffer): Animation {
  let gif: ParsedGif;
  let parsed: ParsedFrame[];
  try {
    gif = parseGIF(data);
    parsed = decompressFrames(gif, true);
  } catch {
    return { name, width: 0, height: 0, frames: [], error: 'This file isn’t a GIF the page can read.', warnings: [] };
  }
  const { width, height } = gif.lsd;
  // The library turns a delay of 0 into 100 ms; the game reads the raw delay, like ImageMagick.
  const delays = gif.frames.filter((frame) => 'image' in frame).map((frame) => ('gce' in frame && frame.gce ? frame.gce.delay : 0));
  const screen = canvas(width, height);
  const ctx = context(screen);
  const patch = canvas(width, height);
  const patchCtx = context(patch);
  const frames: Animation['frames'] = [];
  parsed.forEach((frame, index) => {
    const { left, top, width: w, height: h } = frame.dims;
    const before = frame.disposalType === 3 ? ctx.getImageData(0, 0, width, height) : null;
    patch.width = w;
    patch.height = h;
    patchCtx.putImageData(new ImageData(new Uint8ClampedArray(frame.patch), w, h), 0, 0);
    ctx.drawImage(patch, left, top);
    const image = canvas(width, height);
    context(image).drawImage(screen, 0, 0);
    frames.push({ image, ms: Math.max((delays[index] ?? 0) * 10, MIN_DELAY_MS) });
    if (frame.disposalType === 2) ctx.clearRect(left, top, w, h);
    else if (before) ctx.putImageData(before, 0, 0);
  });

  const warnings: string[] = [];
  let error: string | null = null;
  if (height !== HEIGHT || (width !== NARROW && width !== WIDE)) {
    error = `It is ${width}x${height}: animations must be 160x144 (the Game Boy screen) or 256x144.`;
  }
  const opaque = frames.flatMap(({ image }, index) => {
    const pixels = context(image).getImageData(0, 0, width, height).data;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] === 0) return [];
    return [index + 1];
  });
  if (opaque.length > 0) {
    const which = opaque.length === frames.length ? 'Every frame is' : `Frame${opaque.length > 1 ? 's' : ''} ${opaque.join(', ')} ${opaque.length > 1 ? 'are' : 'is'}`;
    warnings.push(`${which} fully opaque: is the background still there? Only the effect should be drawn, on a transparent background.`);
  }
  return { name, width, height, frames, error, warnings };
}

function totalMs(steps: Step[]): number {
  return steps.reduce((sum, [, ms]) => sum + ms, 0);
}

/** What to draw at a moment of a matchup's loop: the screen frame, and the animation frame if one plays. */
function momentAt(matchup: Matchup, animation: Animation | null, ms: number): { screen: number; frame: number | null } {
  const playable = animation && !animation.error ? animation : null;
  const animationMs = playable ? playable.frames.reduce((sum, frame) => sum + frame.ms, 0) : 1200;
  const parts: [Step[], boolean][] = [
    [[[matchup.rest, REST_MS]], false],
    [matchup.slideIn, false],
    [[[matchup.hold, animationMs]], true],
    [matchup.slideOut, false],
    [[[matchup.rest, REST_MS]], false],
  ];
  const loop = parts.reduce((sum, [steps]) => sum + totalMs(steps), 0);
  let t = ms % loop;
  for (const [steps, playing] of parts) {
    for (const [screen, length] of steps) {
      if (t < length) {
        if (!playing || !playable) return { screen, frame: null };
        let into = t;
        for (let i = 0; i < playable.frames.length; i += 1) {
          if (into < playable.frames[i].ms) return { screen, frame: i };
          into -= playable.frames[i].ms;
        }
        return { screen, frame: null };
      }
      t -= length;
    }
  }
  return { screen: matchup.rest, frame: null };
}

/** The animation frame with the most drawn pixels, for the overview. */
function busiestFrame(animation: Animation): HTMLCanvasElement | null {
  let best: HTMLCanvasElement | null = null;
  let most = -1;
  for (const { image } of animation.frames) {
    const pixels = context(image).getImageData(0, 0, image.width, image.height).data;
    let count = 0;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] !== 0) count += 1;
    if (count > most) {
      most = count;
      best = image;
    }
  }
  return best;
}

function draw(ctx: CanvasRenderingContext2D, matchup: LoadedMatchup, screen: number, overlay: HTMLCanvasElement | null, animation: Animation | null): void {
  ctx.clearRect(0, 0, WIDE, HEIGHT);
  ctx.drawImage(matchup.strip, screen * WIDE, 0, WIDE, HEIGHT, 0, 0, WIDE, HEIGHT);
  if (overlay && animation) {
    const x = matchup.canvas.x + (animation.width === NARROW ? (WIDE - NARROW) / 2 : 0);
    ctx.drawImage(overlay, x, matchup.canvas.y);
  }
}

export function openAnimationPreview(options: AnimationPreviewOptions): { close(): void } {
  const animations: Record<Side, Animation | null> = { player: null, foe: null };
  /** The matchups of a move aimed at a Pokémon, and the views of a field move. */
  let targeted: LoadedMatchup[] = [];
  let field: LoadedMatchup[] = [];
  let fieldMove = false;
  let matchups: LoadedMatchup[] = [];
  let zoom = loadZoom();
  /** The matchup being watched, or null for the overview. */
  let watching: number | null = null;
  let frameRequest = 0;
  let startedAt = 0;

  const dropZones = h('div', { class: 'anim-drops' });
  const zoomBar = h('div', { class: 'anim-zoom', role: 'group', 'aria-label': 'Zoom' });
  const body = h('div', { class: 'anim-body' });

  const scroller = h('div', { class: 'ref-scroll anim-scroll', tabindex: '-1' },
    h('div', { class: 'anim-intro' },
      h('h1', { id: 'animations-title' }, 'Animation preview'),
      h('p', { class: 'ref-lead' }, 'Drop a move animation to see it on the battle screen, with the attacker sliding into place, the way the game plays it. Pick a matchup to watch it in a single or a double battle.'),
    ),
    dropZones,
    h('div', { class: 'anim-toolbar' },
      h('span', { class: 'anim-toolbar-label' }, 'Zoom'), zoomBar,
      h('label', { class: 'anim-field', title: 'Moves aimed at the whole field, like weather and hazards: the game draws them on the screen as they are, instead of lining them up with a target' },
        h('input', {
          type: 'checkbox',
          onchange: (event: Event) => {
            fieldMove = (event.target as HTMLInputElement).checked;
            matchups = fieldMove ? field : targeted;
            watching = null;
            render();
          },
        }),
        'Field move (weather, hazards…): drawn on the screen as it is',
      ),
    ),
    body,
  );

  const dialog = h('dialog', { class: 'reference anim-page', 'aria-labelledby': 'animations-title' },
    h('header', { class: 'topbar' },
      brand(),
      h('span', { class: 'ref-crumb-sep', 'aria-hidden': 'true' }, '/'),
      h('span', { class: 'ref-crumb' }, 'Animation preview'),
      h('button', { type: 'button', class: 'top-link ref-back', onclick: () => options.onClose() }, icon('back', 15), options.backLabel),
    ),
    scroller,
  );

  function stop(): void {
    cancelAnimationFrame(frameRequest);
    frameRequest = 0;
  }

  // -- Drop zones ------------------------------------------------------------

  async function take(side: Side, file: File): Promise<void> {
    animations[side] = decodeGif(file.name, await file.arrayBuffer());
    renderDrops();
    render();
  }

  function renderDrops(): void {
    clear(dropZones);
    for (const { side, title, file } of SIDES) {
      const animation = animations[side];
      const input = h('input', {
        type: 'file', accept: 'image/gif', hidden: true,
        onchange: (event: Event) => {
          const chosen = (event.target as HTMLInputElement).files?.[0];
          if (chosen) void take(side, chosen);
        },
      });
      const zone = h('div', { class: `anim-drop${animation ? ' anim-drop-full' : ''}`, tabindex: '0', role: 'button', 'aria-label': `${title}: drop a GIF or choose one` },
        input,
        h('div', { class: 'anim-drop-title' }, title),
        animation
          ? h('div', { class: 'anim-file' },
            h('div', { class: 'anim-file-name' }, animation.name,
              h('button', {
                type: 'button', class: 'anim-remove', 'aria-label': `Remove ${animation.name}`, title: 'Remove',
                onclick: (event: Event) => {
                  event.stopPropagation();
                  animations[side] = null;
                  renderDrops();
                  render();
                },
              }, icon('close', 14)),
            ),
            animation.error ? null : h('div', { class: 'muted' }, `${animation.width}x${animation.height}, ${animation.frames.length} frames, ${(animation.frames.reduce((sum, f) => sum + f.ms, 0) / 1000).toFixed(2)} s`),
            animation.error ? h('div', { class: 'anim-error' }, icon('warning', 14), animation.error) : null,
            animation.warnings.map((warning) => h('div', { class: 'anim-warning' }, icon('warning', 14), warning)),
          )
          : h('div', { class: 'anim-drop-hint' }, 'Drop the GIF here, or click to choose it', h('span', { class: 'muted' }, ` (${file})`)),
      );
      zone.addEventListener('click', () => input.click());
      zone.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          input.click();
        }
      });
      zone.addEventListener('dragover', (event) => {
        event.preventDefault();
        zone.classList.add('anim-drop-over');
      });
      zone.addEventListener('dragleave', () => zone.classList.remove('anim-drop-over'));
      zone.addEventListener('drop', (event) => {
        event.preventDefault();
        zone.classList.remove('anim-drop-over');
        const dropped = event.dataTransfer?.files?.[0];
        if (dropped) void take(side, dropped);
      });
      dropZones.append(zone);
    }
  }

  // -- Zoom ------------------------------------------------------------------

  function renderZoom(): void {
    clear(zoomBar);
    for (const option of ZOOMS) {
      zoomBar.append(h('button', {
        type: 'button', class: `anim-zoom-option${option === zoom ? ' anim-zoom-on' : ''}`, 'aria-pressed': String(option === zoom),
        onclick: () => {
          zoom = option;
          saveZoom(zoom);
          renderZoom();
          render();
        },
      }, `${option}x`));
    }
  }

  // -- Overview and player ---------------------------------------------------

  function screenCanvas(scale: number): HTMLCanvasElement {
    const element = canvas(WIDE, HEIGHT);
    element.className = 'anim-screen';
    element.style.width = `${WIDE * scale}px`;
    element.style.height = `${HEIGHT * scale}px`;
    return element;
  }

  function renderGrid(): void {
    const cards = matchups.map((matchup, index) => {
      const animation = animations[matchup.attacker];
      const preview = screenCanvas(1);
      const playable = animation && !animation.error ? animation : null;
      draw(context(preview), matchup, matchup.hold, playable ? busiestFrame(playable) : null, playable);
      return h('button', { type: 'button', class: 'anim-card', onclick: () => watch(index) },
        preview,
        h('span', { class: 'anim-card-label' }, matchup.label),
        playable ? null : h('span', { class: 'muted' }, `No ${matchup.attacker === 'player' ? 'player' : 'foe'} side yet`),
      );
    });
    body.append(
      h('h2', { class: 'anim-section' }, 'Single battle'),
      h('div', { class: 'anim-grid' }, cards.filter((_, i) => matchups[i].battle === 'single')),
      h('h2', { class: 'anim-section' }, 'Double battle'),
      h('div', { class: 'anim-grid' }, cards.filter((_, i) => matchups[i].battle === 'double')),
    );
  }

  function renderPlayer(index: number): void {
    const matchup = matchups[index];
    const animation = animations[matchup.attacker];
    const playable = animation && !animation.error ? animation : null;
    const screen = screenCanvas(zoom);
    const ctx = context(screen);
    const step = (by: number) => watch((index + by + matchups.length) % matchups.length);
    body.append(
      h('div', { class: 'anim-player-bar' },
        h('button', { type: 'button', class: 'btn', onclick: () => watch(null) }, icon('back', 14), 'All matchups'),
        h('div', { class: 'anim-player-nav' },
          h('button', { type: 'button', class: 'btn', 'aria-label': 'Previous matchup', title: 'Previous matchup (←)', onclick: () => step(-1) }, '←'),
          h('span', { class: 'anim-player-title' }, matchup.label, h('span', { class: 'muted' }, ` ${index + 1} of ${matchups.length}`)),
          h('button', { type: 'button', class: 'btn', 'aria-label': 'Next matchup', title: 'Next matchup (→)', onclick: () => step(1) }, '→'),
        ),
      ),
      h('div', { class: 'anim-stage' }, screen),
    );
    if (!playable) {
      body.append(h('p', { class: 'anim-missing' }, `Drop the ${matchup.attacker === 'player' ? 'player’s' : 'foe’s'} side above to see the animation in this matchup.`));
    }
    startedAt = performance.now();
    const tick = (now: number) => {
      const moment = momentAt(matchup, playable, now - startedAt);
      draw(ctx, matchup, moment.screen, moment.frame === null || !playable ? null : playable.frames[moment.frame].image, playable);
      frameRequest = requestAnimationFrame(tick);
    };
    frameRequest = requestAnimationFrame(tick);
  }

  function render(): void {
    stop();
    clear(body);
    if (matchups.length === 0) return;
    if (watching === null) renderGrid();
    else renderPlayer(watching);
  }

  function watch(index: number | null): void {
    watching = index;
    render();
  }

  // Arrows step through the matchups; Escape goes back to the overview, then leaves the page.
  dialog.addEventListener('keydown', (event) => {
    if (watching === null || (event.target as Element).closest('input, select, textarea')) return;
    if (event.key === 'ArrowLeft') watch((watching - 1 + matchups.length) % matchups.length);
    else if (event.key === 'ArrowRight') watch((watching + 1) % matchups.length);
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    if (watching !== null) watch(null);
    else options.onClose();
  });

  renderDrops();
  renderZoom();
  body.append(h('p', { class: 'muted' }, 'Loading the battle screen…'));
  loadPack()
    .then((loaded) => {
      targeted = loaded.matchups;
      field = fieldViews(targeted);
      matchups = fieldMove ? field : targeted;
      render();
    })
    .catch((error: Error) => {
      clear(body);
      body.append(h('p', { class: 'anim-error' }, icon('warning', 14), error.message));
    });

  document.body.append(dialog);
  dialog.showModal();

  return {
    close() {
      stop();
      dialog.close();
      dialog.remove();
    },
  };
}
