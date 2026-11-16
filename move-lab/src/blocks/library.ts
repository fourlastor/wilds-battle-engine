// Builds block workspaces without the editor: built-in moves opened as blocks, and starting points.
import type { EffectInfo, MoveInfo } from '../engine/engine.ts';
import type { Category, MoveSheet } from '../model.ts';

export interface BlockState {
  type: string;
  x?: number;
  y?: number;
  deletable?: boolean;
  fields?: Record<string, unknown>;
  inputs?: Record<string, { block?: BlockState; shadow?: BlockState }>;
  next?: { block: BlockState };
  extraState?: unknown;
}

export interface WorkspaceState {
  blocks: { languageVersion: number; blocks: BlockState[] };
}

type Input = { block?: BlockState; shadow?: BlockState };

const shadow = (value: number): BlockState => ({ type: 'mlab_number', fields: { NUM: value } });
const num = (value: number): Input => ({ shadow: shadow(value) });
const plug = (block: BlockState, fallback = 0): Input => ({ shadow: shadow(fallback), block });
const socket = (block: BlockState): Input => ({ block });

function make(type: string, fields?: Record<string, unknown>, inputs?: BlockState['inputs'], options?: string[]): BlockState {
  const state: BlockState = { type };
  if (fields && Object.keys(fields).length) state.fields = fields;
  if (inputs) state.inputs = inputs;
  if (options?.length) state.extraState = { options };
  return state;
}

function chain(blocks: BlockState[]): BlockState | undefined {
  for (let index = blocks.length - 2; index >= 0; index -= 1) blocks[index].next = { block: blocks[index + 1] };
  return blocks[0];
}

const body = (blocks: BlockState[]): Input => ({ block: chain(blocks) });

/** Rough on-screen height of a stack, to place a second stack below the first. */
function height(block: BlockState | undefined): number {
  let total = 0;
  for (let current = block; current; current = current.next?.block) {
    total += 56;
    const options = (current.extraState as { options?: string[] } | undefined)?.options?.length ?? 0;
    total += options * 36;
    for (const name of ['DO', 'ELSE']) {
      if (current.inputs?.[name]) total += height(current.inputs[name].block) + 34;
    }
  }
  return total;
}

export function workspaceState(target: string, main: BlockState[], hooks: { hit?: BlockState[]; interrupt?: BlockState[] } = {}): WorkspaceState {
  const tops: BlockState[] = [];
  let y = 28;
  const place = (type: string, stack: BlockState[], extra: Partial<BlockState>) => {
    const first = chain(stack);
    const hat: BlockState = { type, x: 28, y, ...extra };
    if (first) hat.next = { block: first };
    tops.push(hat);
    y += 64 + height(first) + 90;
  };
  place('mlab_on_use', main, { deletable: false, fields: { TARGET: target } });
  if (hooks.hit) place('mlab_on_hit', hooks.hit, {});
  if (hooks.interrupt) place('mlab_on_interrupt', hooks.interrupt, {});
  return { blocks: { languageVersion: 0, blocks: tops } };
}

// ---------------------------------------------------------------------------
// Block shorthands

type DamageOptions = { only?: string; drain?: number; min_hp?: number; accuracy?: number; typeless?: boolean; recoil?: number; high_crit?: boolean; always_crit?: boolean };

function damage(power: number | BlockState, options: DamageOptions = {}): BlockState {
  const fields: Record<string, unknown> = {};
  const rows: string[] = [];
  if (options.drain !== undefined) (rows.push('drain'), (fields.DRAIN = options.drain));
  if (options.min_hp !== undefined) (rows.push('min_hp'), (fields.MIN_HP = options.min_hp));
  if (options.accuracy !== undefined) (rows.push('accuracy'), (fields.ACC = options.accuracy));
  if (options.typeless) rows.push('typeless');
  if (options.recoil !== undefined) (rows.push('recoil'), (fields.RECOIL = options.recoil));
  if (options.high_crit) rows.push('high_crit');
  if (options.always_crit) rows.push('always_crit');
  if (options.only) (rows.push('only'), (fields.ONLY = options.only));
  return make('mlab_damage', fields, { POWER: typeof power === 'number' ? num(power) : plug(power, 40) }, rows);
}

function stats(who: 'user' | 'target' | 'each', rows: [string, number][], chance?: number): BlockState {
  const fields: Record<string, unknown> = { WHO: who, STAT: rows[0][0], STAGES: String(rows[0][1]) };
  const options: string[] = [];
  rows.slice(1).forEach(([stat, delta], index) => {
    options.push(`stat#${index + 1}`);
    fields[`STAT_${index + 1}`] = stat;
    fields[`STAGES_${index + 1}`] = String(delta);
  });
  if (chance !== undefined) {
    options.push('chance');
    fields.CHANCE = chance;
  }
  return make('mlab_stats', fields, undefined, options);
}

const heal = (percent: number, quiet = false) => make('mlab_heal', { PERCENT: percent }, undefined, quiet ? ['quiet'] : []);
const statusIs = (who: 'user' | 'target', op: 'IS' | 'NOT', status: string) => make('mlab_status_is', { WHO: who, OP: op, STATUS: status });
const weatherIs = (op: 'IS' | 'NOT', weather: string) => make('mlab_weather_is', { OP: op, WEATHER: weather });
const not = (inner: BlockState) => make('mlab_not', undefined, { A: socket(inner) });
const both = (a: BlockState, b: BlockState) => make('mlab_and_or', { OP: 'AND' }, { A: socket(a), B: socket(b) });
const either = (a: BlockState, b: BlockState) => make('mlab_and_or', { OP: 'OR' }, { A: socket(a), B: socket(b) });
const when = (condition: BlockState, then: BlockState[]) => make('mlab_if', undefined, { COND: socket(condition), DO: body(then) });
const whenElse = (condition: BlockState, then: BlockState[], otherwise: BlockState[]) =>
  make('mlab_if_else', undefined, { COND: socket(condition), DO: body(then), ELSE: body(otherwise) });
const forceMove = (turns: number | BlockState, policy: string) =>
  make('mlab_force_move', { POLICY: policy }, { TURNS: typeof turns === 'number' ? num(turns) : plug(turns, 2) });

/** Engine fractions arrive as 32-bit floats; show them as tidy percentages. */
const percent = (fraction: unknown) => Math.round(Number(fraction) * 10000) / 100;

// ---------------------------------------------------------------------------
// Built-in moves

function effectBlock(effect: EffectInfo): BlockState {
  switch (effect.kind) {
    case 'Damage':
      return damage(Number(effect.power), {
        recoil: effect.recoil === null ? undefined : percent(effect.recoil),
        drain: effect.drain === null ? undefined : percent(effect.drain),
        high_crit: effect.high_crit === true,
        always_crit: effect.always_crit === true,
      });
    case 'MultiHit':
      return make('mlab_multi_hit', { MIN: effect.min_hits, MAX: effect.max_hits, POWER: effect.power });
    case 'FixedDamage':
      return make('mlab_exact_damage', undefined, { AMOUNT: num(Number(effect.amount)) });
    case 'LevelDamage':
      return make('mlab_level_damage');
    case 'Ohko':
      return make('mlab_ohko');
    case 'Stats': {
      const chance = Number(effect.chance);
      return stats(effect.self ? 'user' : 'target', effect.stages as [string, number][], chance < 1 ? percent(chance) : undefined);
    }
    case 'Status':
      return make('mlab_status', { STATUS: effect.status, CHANCE: percent(effect.chance) }, undefined, effect.replace ? ['replace'] : []);
    case 'Confuse':
      return make('mlab_confuse_target');
    case 'Flinch':
      return make('mlab_flinch', { CHANCE: percent(effect.chance) });
    case 'Bind':
      return make('mlab_bind');
    case 'Protect':
      return make('mlab_protect');
    case 'Heal':
      return heal(percent(effect.fraction), effect.hide_message === true);
    case 'Weather':
      return make('mlab_weather', { WEATHER: effect.weather, TURNS: effect.turns });
    case 'TwoTurn':
      return make(
        'mlab_two_turn',
        { MESSAGE: String(effect.charge_message).split('{0}').join('{user}'), POWER: effect.power, ...(effect.semi_invulnerable ? { PLACE: effect.hidden } : {}) },
        undefined,
        [effect.semi_invulnerable ? 'hidden' : '', effect.skip_in_sun ? 'skip_sun' : ''].filter(Boolean),
      );
    case 'Consecutive':
      return make(
        'mlab_consecutive',
        { MIN: effect.min_turns, MAX: effect.max_turns, POWER: effect.power },
        undefined,
        [effect.confuse_after ? 'confuse' : '', effect.double_power ? 'double' : ''].filter(Boolean),
      );
    default:
      return make('mlab_splash');
  }
}

interface Authored {
  main: BlockState[];
  hit?: BlockState[];
  interrupt?: BlockState[];
  sheet?: Partial<MoveSheet>;
}


// Shorthands for the rebuilt scripted moves below.
const state = (who: 'user' | 'target', what: string) => make('mlab_state_is', { WHO: who, STATE: what });
const fact = (who: 'user' | 'target', what: string) => make('mlab_hp', { WHO: who, FACT: what });
const arith = (op: string, a: Input, b: Input) => make('mlab_arith', { OP: op }, { A: a, B: b });
const compare = (a: Input, op: string, b: Input) => make('mlab_compare', { OP: op }, { A: a, B: b });
const minMax = (op: 'MIN' | 'MAX', a: Input, b: Input) => make('mlab_min_max', { OP: op }, { A: a, B: b });
const landed = (result = 'hit') => make('mlab_hit_landed', { RESULT: result });
const typeIs = (who: 'user' | 'target', type: string) => make('mlab_type_is', { WHO: who, OP: 'IS', TYPE: type });
const markHere = (scope: string, name: string) => make('mlab_has_mark', { SCOPE: scope, NAME: name });
const effectOn = (scope: string, name: string) => make('mlab_effect_active', { SCOPE: scope, NAME: name });
const restore = (who: 'user' | 'target', percent: number) => make('mlab_restore', { WHO: who, UNIT: 'PERCENT' }, { AMOUNT: num(percent) });
const giveStatus = (who: 'user' | 'target' | 'each', status: string, chance = 100) => make('mlab_status', { WHO: who, STATUS: status, CHANCE: chance });
/** An effect that fails the move when it is already there, as `if not ctx:start_effect(...) then ctx:fail() end`. */
const freshEffect = (scope: string, name: string, turns: number | null, rules: BlockState[]) => [
  when(effectOn(scope, name), [make('mlab_fail')]),
  make('mlab_effect', { SCOPE: scope, NAME: name, ...(turns ? { TURNS: turns } : {}) }, { RULES: body(rules) }, turns ? [] : ['forever']),
];
/** Burns, after thawing the target, as Scald does. */
const scalding = (power: number): Authored => ({
  main: [damage(power), when(landed(), [make('mlab_cure', { WHO: 'target', STATUS: 'Frozen' }), giveStatus('target', 'Burned', 30)])],
});
/** Stomp and Steamroller: double power and sure to hit on a minimized target. */
const minimizedStomp = () => [
  whenElse(markHere('target', 'minimized'), [make('mlab_damage', {}, { POWER: num(130) }, ['never_miss'])], [damage(65)]),
  when(landed(), [make('mlab_flinch', { WHO: 'target', CHANCE: 30 })]),
];
const powderStatus = (status: string): Authored => ({ main: [when(typeIs('target', 'Grass'), [make('mlab_fail')]), giveStatus('target', status)] });
const all = (...conditions: BlockState[]) => conditions.reduce((a, b) => both(a, b));
const reaches = (who: 'target' | 'each' = 'target') => make('mlab_if_reaches', { WHO: who });
/** Stops the move here unless it gets through, as `if not ctx:try_hit(ctx.target) then return end`. */
const unlessReached = (block = reaches()) => when(not(block), [make('mlab_stop')]);
const exact = (amount: BlockState) => make('mlab_exact_damage', {}, { AMOUNT: plug(amount, 1) });
const half = (who: 'user' | 'target') => minMax('MAX', num(1), plug(make('mlab_round', undefined, { A: plug(arith('DIVIDE', plug(fact(who, 'hp')), num(2))) })));
/** Kept from leaving the battle while the user stays in. */
const trapped = (who: 'target' | 'each') =>
  make('mlab_effect', { SCOPE: who, NAME: 'trapped' }, { RULES: body([make('mlab_rule_trapped', undefined, undefined, ['by_user'])]) }, ['forever']);
const free = (who: 'target' | 'each') =>
  all(not(make('mlab_state_is', { WHO: who, STATE: 'fainted' })), not(make('mlab_state_is', { WHO: who, STATE: 'linked_trap' })), not(make('mlab_state_is', { WHO: 'user', STATE: 'fainted' })));
const trapAfterHit = (power: number): Authored => ({ main: [damage(power), when(both(landed(), free('target')), [trapped('target')])] });
const trapStatus = (reach: BlockState): Authored => ({
  main: [unlessReached(reach), when(either(make('mlab_state_is', { WHO: 'target', STATE: 'linked_trap' }), effectOn('target', 'trapped')), [make('mlab_fail')]), trapped('target')],
});
/** Wrap, Fire Spin and the like: hold the target for 4 or 5 turns unless the hit landed on a substitute. */
const binding = (strike: BlockState[]): Authored => ({ main: [...strike, when(both(landed(), not(landed('substitute'))), [make('mlab_bind')])] });
const seeded = (scope: 'target') =>
  make('mlab_effect', { SCOPE: scope, NAME: 'leech_seed' }, { RULES: body([make('mlab_rule_drain', { PERCENT: 12.5, TO: 'user' })]) }, ['forever']);
const lockOn = (): Authored => ({
  main: [
    when(markHere('user', 'lock_on'), [make('mlab_fail')]),
    unlessReached(),
    make('mlab_effect', { SCOPE: 'user', NAME: 'lock_on', TURNS: 2 }, { RULES: body([make('mlab_rule_always_hit', { AGAINST: 'target' })]) }),
  ],
});
const screensDown = (power: number): Authored => ({
  main: [unlessReached(), ...['reflect', 'light_screen', 'aurora_veil'].map((name) => make('mlab_end_effect', { NAME: name, SCOPE: 'target_side' })), damage(power)],
});
/** A block with the option "the move fails if nothing changes". */
const orFail = (block: BlockState): BlockState => {
  const options = (block.extraState as { options?: string[] } | undefined)?.options ?? [];
  return { ...block, extraState: { options: [...options, 'fails'] } };
};
/** Reflect and Light Screen: × 0.5 damage from one kind of move for 5 turns, a little less with several Pokémon. */
const screen = (name: string, category: string, asScreen: boolean) =>
  make('mlab_effect', { SCOPE: 'user_side', NAME: name, TURNS: 5 }, {
    RULES: body([make('mlab_rule_damage_taken', { FACTOR: 0.5, CATEGORY: category }, undefined, ['doubles', 'not_on_crit', ...(asScreen ? ['screen'] : [])])]),
  });
const allStats = ['Attack', 'Defense', 'SpAttack', 'SpDefense', 'Speed'];
/** Moonlight and Synthesis: half the user's HP in clear weather or strong winds, two thirds in sun, a quarter otherwise. */
const sunHeal = (): Authored => ({
  main: [
    when(compare(plug(fact('user', 'hp')), 'EQ', plug(fact('user', 'max_hp'))), [make('mlab_fail')]),
    whenElse(either(weatherIs('IS', 'None'), weatherIs('IS', 'StrongWinds')), [restore('user', 50)], [whenElse(weatherIs('IS', 'Sun'), [restore('user', 66.67)], [restore('user', 25)])]),
    make('mlab_message', { TEXT: '{user} regained health!' }),
  ],
});
/** Return and its kin: power from happiness, as `math.max(1, math.floor(x * 2 / 5))`. */
const byHappiness = (inverted: boolean) => {
  const happiness = plug(fact('user', 'happiness'));
  const amount = inverted ? plug(arith('MINUS', num(255), happiness)) : happiness;
  const scaled = plug(arith('DIVIDE', plug(arith('MULTIPLY', amount, num(2))), num(5)));
  return [damage(minMax('MAX', num(1), plug(make('mlab_round', undefined, { A: scaled }))))];
};
/** One power or another, as the original's `cond and a or b`. */
/** 150 power scaled by the user's share of HP, at least 1. */
const byHp = () =>
  minMax('MAX', num(1), plug(arith('DIVIDE', plug(arith('MULTIPLY', num(150), plug(fact('user', 'hp')))), plug(fact('user', 'max_hp')))));
const powerIf = (cond: BlockState, a: number, b: number) => [whenElse(cond, [damage(a)], [damage(b)])];
const recharging = (power: number): Authored => ({ main: [damage(power), when(landed(), [make('mlab_recharge')])] });
const defenseStat = (power: number) => make('mlab_damage', { DEF_STAT: 'Defense' }, { POWER: num(power) }, ['defense']);
const mark = (scope: string, name: string, value: number, turns?: number) =>
  make('mlab_mark', { SCOPE: scope, NAME: name, ...(turns ? { TURNS: turns } : {}) }, { VALUE: num(value) }, turns ? ['turns'] : []);

/** Grass Knot and Low Kick: the first weight the target reaches picks the power. */
function byWeight(steps: [number, number][], otherwise: number): BlockState[] {
  const [[weight, power], ...rest] = steps;
  const heavy = compare(plug(fact('target', 'weight')), 'GTE', num(weight));
  return [whenElse(heavy, [damage(power)], rest.length ? byWeight(rest, otherwise) : [damage(otherwise)])];
}

/** Electro Ball: 40 to 150 power by how many times faster the user is, up to four. */
function bySpeedRatio(): BlockState[] {
  const ratio = () =>
    plug(minMax('MIN', num(4), plug(make('mlab_round', undefined, { A: plug(arith('DIVIDE', plug(fact('user', 'speed')), plug(minMax('MAX', num(1), plug(fact('target', 'speed')))))) }))));
  const powers = [150, 120, 80, 60];
  const step = (index: number): BlockState[] =>
    index === powers.length ? [damage(40)] : [whenElse(compare(ratio(), 'GTE', num(4 - index)), [damage(powers[index])], step(index + 1))];
  return step(0);
}

/** Flail and Reversal: the lower the user's HP, out of 48, the higher the power. */
function byLowHp(): BlockState[] {
  const ratio = () =>
    plug(minMax('MAX', num(1), plug(make('mlab_round', undefined, { A: plug(arith('DIVIDE', plug(arith('MULTIPLY', plug(fact('user', 'hp')), num(48))), plug(fact('user', 'max_hp')))) }))));
  const steps: [number, number][] = [[2, 200], [5, 150], [10, 100], [17, 80], [33, 40]];
  const step = (index: number): BlockState[] =>
    index === steps.length ? [damage(20)] : [whenElse(compare(ratio(), 'LT', num(steps[index][0])), [damage(steps[index][1])], step(index + 1))];
  return step(0);
}

/** Crush Grip and Wring Out: up to 120 power by the target's share of HP, rounded the way the games do. */
function byTargetHp(): BlockState[] {
  const round = (value: Input) => plug(make('mlab_round', undefined, { A: value }));
  const ratio = round(plug(arith('DIVIDE', plug(arith('MULTIPLY', plug(fact('target', 'hp')), num(4096))), plug(fact('target', 'max_hp')))));
  const scaled = round(plug(arith('DIVIDE', plug(arith('ADD', plug(arith('MULTIPLY', num(12000), ratio)), num(2047))), num(4096))));
  return [damage(minMax('MAX', num(1), round(plug(arith('DIVIDE', scaled, num(100)))))) ];
}

/** A two-hit move whose second hit never misses, with something after each hit, stopping when one misses or the target faints. */
function twoHits(power: number, after: BlockState): Authored {
  return {
    main: [
      make('mlab_repeat', undefined, {
        TIMES: num(2),
        DO: body([
          whenElse(compare(plug(make('mlab_repeat_count'), 1), 'GT', num(1)), [make('mlab_damage', {}, { POWER: num(power) }, ['never_miss'])], [damage(power)]),
          when(not(landed()), [make('mlab_stop')]),
          after,
          when(make('mlab_state_is', { WHO: 'target', STATE: 'fainted' }), [make('mlab_stop')]),
        ]),
      }),
    ],
  };
}

/** Thunder and Hurricane: sure to hit in rain, 50% accurate in sun. */
const stormy = (power: number, after: BlockState): Authored => ({
  main: [
    whenElse(
      weatherIs('IS', 'Rain'),
      [make('mlab_damage', {}, { POWER: num(power) }, ['never_miss'])],
      [whenElse(weatherIs('IS', 'Sun'), [damage(power, { accuracy: 50 })], [damage(power)])],
    ),
    when(landed(), [after]),
  ],
});

/** Charges on the first turn, raising a stat, then hits on the second, as Skull Bash does. */
const charging = (power: number, first: BlockState[]): Authored => ({
  main: [when(make('mlab_first_turn'), [...first, forceMove(2, 'SameTarget'), make('mlab_stop')]), make('mlab_announce'), damage(power)],
});

/** Says a message and maybe hides on the first turn, then strikes on the second. */
const twoTurns = (message: string, place: string | null, strike: BlockState[]): Authored => ({
  main: [
    when(make('mlab_first_turn'), [
      make('mlab_message', { TEXT: message }),
      ...(place ? [make('mlab_hide', { HIDDEN: place })] : []),
      forceMove(2, 'SameTarget'),
      make('mlab_stop'),
    ]),
    make('mlab_announce'),
    ...strike,
  ],
});

/** Punishment: 60 power, plus 20 for each stage the target has raised, up to 200. */
function punishment(): BlockState[] {
  const raised = (stat: string) => plug(minMax('MAX', num(0), plug(make('mlab_stage', { WHO: 'target', STAT: stat }))));
  const stats = ['Attack', 'Defense', 'SpAttack', 'SpDefense', 'Speed', 'Accuracy', 'Evasion'];
  const total = stats.slice(1).reduce((sum, stat) => plug(arith('ADD', sum, raised(stat))), raised(stats[0]));
  return [damage(minMax('MIN', num(200), plug(arith('ADD', num(60), plug(arith('MULTIPLY', num(20), total))))))];
}

/** The blocks, in a “for each Pokémon the move is aimed at” block. */
const loop = (stack: BlockState[]): Authored => ({ main: [make('mlab_for_each', { GROUP: 'targets' }, { DO: body(stack) })] });

/** The engine cannot describe a script, so the scripted built-ins are rebuilt by hand, block for line. */
const SCRIPTED: Record<string, () => Authored> = {
  charge: () => ({ main: [stats('user', [['SpDefense', 1]]), make('mlab_boost_next', { TYPE: 'Electric', MULT: 2 })] }),
  'dream-eater': () => ({ main: [when(statusIs('target', 'NOT', 'Asleep'), [make('mlab_fail')]), damage(100, { drain: 50 })] }),
  explosion: () => ({ main: [make('mlab_faint_user'), damage(250)] }),
  facade: () => ({
    main: [
      whenElse(
        either(statusIs('user', 'IS', 'Burned'), either(statusIs('user', 'IS', 'Paralyzed'), either(statusIs('user', 'IS', 'Poisoned'), statusIs('user', 'IS', 'BadlyPoisoned')))),
        [damage(140)],
        [damage(70)],
      ),
    ],
  }),
  'false-swipe': () => ({ main: [damage(40, { min_hp: 1 })] }),
  'hyper-beam': () => ({ main: [damage(150), when(make('mlab_hit_landed'), [make('mlab_recharge')])] }),
  'morning-sun': () => ({
    main: [whenElse(weatherIs('IS', 'Sun'), [heal(66.67)], [whenElse(weatherIs('IS', 'Sandstorm'), [heal(25)], [heal(50)])])],
  }),
  rage: () => ({ main: [make('mlab_watch_hits'), damage(20)], hit: [stats('user', [['Attack', 1]])] }),
  snore: () => ({
    main: [
      when(statusIs('user', 'NOT', 'Asleep'), [make('mlab_fail')]),
      damage(50),
      when(make('mlab_hit_landed'), [make('mlab_flinch', { CHANCE: 30 })]),
    ],
    sheet: { usableWhileAsleep: true },
  }),
  'solar-beam': () => ({
    main: [
      when(both(make('mlab_first_turn'), weatherIs('NOT', 'Sun')), [
        make('mlab_message', { TEXT: '{user} took in sunlight!' }),
        forceMove(2, 'SameTarget'),
        make('mlab_stop'),
      ]),
      make('mlab_announce'),
      damage(120),
    ],
  }),
  thrash: () => ({
    main: [
      when(not(make('mlab_in_sequence')), [
        forceMove(make('mlab_random', undefined, { FROM: num(2), TO: num(3) }), 'RandomOpponent'),
      ]),
      damage(120),
      when(not(make('mlab_hit_landed')), [
        when(make('mlab_last_turn'), [make('mlab_confuse_self')]),
        make('mlab_break_sequence'),
        make('mlab_stop'),
      ]),
      when(make('mlab_last_turn'), [make('mlab_confuse_self')]),
    ],
    interrupt: [when(make('mlab_last_turn'), [make('mlab_confuse_self')]), make('mlab_break_sequence')],
  }),
  // Scripted built-ins rebuilt as blocks, checked by npm run test:blocks.
  'air-cutter': () => ({ main: [make('mlab_for_each', { GROUP: 'targets' }, { DO: body([damage(60, { high_crit: true, only: 'each' })]) })] }),
  acid: () => ({
    main: [make('mlab_for_each', { GROUP: 'targets' }, { DO: body([damage(40, { only: 'each' }), when(make('mlab_hit_landed'), [stats('each', [['SpDefense', -1]], 10)])]) })],
  }),
  'body-press': () => ({ main: [make('mlab_damage', { ATK_WHO: 'user', ATK_STAT: 'Defense' }, { POWER: num(80) }, ['attack'])] }),
  avalanche: () => ({ main: [whenElse(make('mlab_hit_by_target', { WHO: 'target' }), [damage(120)], [damage(60)])] }),
  'aqua-ring': () => ({
    main: [when(make('mlab_effect_active', { SCOPE: 'user', NAME: 'aqua_ring' }), [make('mlab_fail')]), make('mlab_effect', { SCOPE: 'user', NAME: 'aqua_ring' }, { RULES: body([make('mlab_rule_heal', { PERCENT: 6.25 })]) }, ['forever'])],
  }),
  // Single-target scripted moves.
  'grassy-glide': () => loop([damage(55, { only: 'each' })]),
  overdrive: () => ({ main: [damage(80)] }),
  'dynamax-cannon': () => loop([damage(100, { only: 'each' })]),
  'dragon-darts': () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 2, POWER: 50 })]),
  'parabolic-charge': () => ({ main: [damage(65, { drain: 50 })] }),
  celebrate: () => ({ main: [make('mlab_message', { TEXT: 'Congratulations!' })] }),
  'self-destruct': () => ({ main: [damage(200), make('mlab_faint_user')] }),
  'snipe-shot': () => loop([damage(80, { high_crit: true, only: 'each' })]),
  'hold-back': () => ({ main: [damage(40, { min_hp: 1 })] }),
  acrobatics: () => ({ main: powerIf(state('user', 'item'), 55, 110) }),
  'foul-play': () => ({ main: [make('mlab_damage', { ATK_WHO: 'target', ATK_STAT: 'Attack' }, { POWER: num(95) }, ['attack'])] }),
  payback: () => ({ main: powerIf(state('target', 'acted'), 100, 50) }),
  psyshock: () => ({ main: [defenseStat(80)] }),
  'secret-sword': () => ({ main: [defenseStat(85)] }),
  psystrike: () => ({ main: [defenseStat(100)] }),
  'aromatic-mist': () => ({ main: [make('mlab_sure', undefined, { DO: body([stats('target', [['SpDefense', 1]])]) })] }),
  'blast-burn': () => recharging(150),
  eternabeam: () => recharging(160),
  'frenzy-plant': () => recharging(150),
  'giga-impact': () => recharging(150),
  'hydro-cannon': () => recharging(150),
  'meteor-assault': () => recharging(150),
  'prismatic-laser': () => recharging(160),
  'roar-of-time': () => recharging(150),
  'rock-wrecker': () => recharging(150),
  'power-trip': () => ({ main: [damage(arith('ADD', num(20), plug(arith('MULTIPLY', num(20), plug(make('mlab_raised_stages', { WHO: 'user' }))))))] }),
  'stored-power': () => ({ main: [damage(arith('ADD', num(20), plug(arith('MULTIPLY', num(20), plug(make('mlab_raised_stages', { WHO: 'user' }))))))] }),
  assurance: () => ({ main: powerIf(state('target', 'hurt'), 120, 60) }),
  'stomping-tantrum': () => ({ main: powerIf(make('mlab_last_failed'), 150, 75) }),
  chatter: () => ({ main: [damage(65), when(landed(), [make('mlab_confuse_target')])] }),
  gust: () => ({ main: powerIf(state('target', 'Air'), 80, 40) }),
  retaliate: () => ({ main: powerIf(make('mlab_ally_fainted'), 140, 70) }),
  'dragon-energy': () => ({ main: [damage(byHp())] }),
  eruption: () => ({ main: [damage(byHp())] }),
  'water-spout': () => ({ main: [damage(byHp())] }),
  'chip-away': () => ({ main: [make('mlab_damage', {}, { POWER: num(70) }, ['ignore_stages'])] }),
  'darkest-lariat': () => ({ main: [make('mlab_damage', {}, { POWER: num(85) }, ['ignore_stages'])] }),
  'sacred-sword': () => ({ main: [make('mlab_damage', {}, { POWER: num(90) }, ['ignore_stages'])] }),
  revenge: () => ({ main: powerIf(make('mlab_hit_by_target', { WHO: 'target' }), 120, 60) }),
  brine: () => ({ main: powerIf(compare(plug(arith('MULTIPLY', plug(fact('target', 'hp')), num(2))), 'LTE', plug(fact('target', 'max_hp'))), 130, 65) }),
  hex: () => ({ main: powerIf(make('mlab_status_is', { WHO: 'target', OP: 'IS', STATUS: 'Any' }), 130, 65) }),
  'hyperspace-hole': () => ({ main: [make('mlab_break_protect'), make('mlab_damage', {}, { POWER: num(80) }, ['through'])] }),
  haze: () => ({ main: [make('mlab_for_each', { GROUP: 'everyone' }, { DO: body([make('mlab_reset_stats', { WHO: 'each' })]) })] }),
  'first-impression': () => ({ main: [when(not(make('mlab_first_turn_out')), [make('mlab_fail')]), damage(90)] }),
  minimize: () => ({ main: [stats('user', [['Evasion', 2]]), mark('user', 'minimized', 1)] }),
  'fell-stinger': () => ({ main: [damage(50), when(landed('fainted'), [stats('user', [['Attack', 3]])])] }),
  'defense-curl': () => ({ main: [stats('user', [['Defense', 1]]), mark('user', 'defense_curl', 1)] }),
  covet: () => ({ main: [damage(60), when(landed(), [make('mlab_steal_item')])] }),
  thief: () => ({ main: [damage(60), when(landed(), [make('mlab_steal_item')])] }),
  'spectral-thief': () => ({ main: [make('mlab_steal_boosts'), damage(90)] }),
  'mind-blown': () => ({ main: [damage(150), make('mlab_hurt', { WHO: 'user', UNIT: 'PERCENT' }, { AMOUNT: num(50) })] }),
  'steel-beam': () => ({ main: [damage(140), make('mlab_hurt', { WHO: 'user', UNIT: 'PERCENT' }, { AMOUNT: num(50) })] }),
  'sacred-fire': () => ({ main: [damage(100), when(landed(), [make('mlab_status', { WHO: 'target', STATUS: 'Burned', CHANCE: 50 })])] }),
  'last-resort': () => ({ main: [when(not(make('mlab_used_all')), [make('mlab_fail')]), damage(140)] }),
  'gyro-ball': () => ({
    main: [
      damage(minMax('MIN', num(150), plug(arith('ADD', plug(make('mlab_round', undefined, { A: plug(arith('DIVIDE', plug(arith('MULTIPLY', num(25), plug(fact('target', 'speed')))), plug(minMax('MAX', num(1), plug(fact('user', 'speed')))))) })), num(1))))),
    ],
  }),
  round: () => ({
    main: [...powerIf(make('mlab_has_mark', { SCOPE: 'field', NAME: 'round' }), 120, 60), mark('field', 'round', 1, 1), make('mlab_hurry')],
  }),
  'apple-acid': () => ({ main: [damage(80), when(landed(), [stats('target', [['SpDefense', -1]])])] }),
  'fusion-bolt': () => ({ main: [...powerIf(markHere('field', 'fusion_flare'), 200, 100), mark('field', 'fusion_bolt', 1, 1)] }),
  'fusion-flare': () => ({ main: [...powerIf(markHere('field', 'fusion_bolt'), 200, 100), mark('field', 'fusion_flare', 1, 1)] }),
  surf: () => loop([whenElse(make('mlab_state_is', { WHO: 'each', STATE: 'Underwater' }), [damage(180, { only: 'each' })], [damage(90, { only: 'each' })])]),
  earthquake: () => loop([whenElse(make('mlab_state_is', { WHO: 'each', STATE: 'Underground' }), [damage(200, { only: 'each' })], [damage(100, { only: 'each' })])]),
  'freezy-frost': () => ({ main: [damage(100), when(landed(), [make('mlab_sure', undefined, { DO: body([make('mlab_for_each', { GROUP: 'everyone' }, { DO: body([make('mlab_reset_stats', { WHO: 'each' })]) })]) })])] }),
  venoshock: () => ({
    main: powerIf(either(make('mlab_status_is', { WHO: 'target', OP: 'IS', STATUS: 'Poisoned' }), make('mlab_status_is', { WHO: 'target', OP: 'IS', STATUS: 'BadlyPoisoned' })), 130, 65),
  }),
  'pay-day': () => ({
    main: [damage(40), when(landed(), [make('mlab_payout', undefined, { AMOUNT: plug(arith('MULTIPLY', plug(fact('user', 'level')), num(5))) }), make('mlab_message', { TEXT: 'Coins were scattered everywhere!' })])],
  }),
  mist: () => ({ main: freshEffect('user_side', 'mist', 5, [make('mlab_rule_block_drops')]) }),
  safeguard: () => ({ main: freshEffect('user_side', 'safeguard', 5, [make('mlab_rule_block_status', { STATUS: 'Any' }, undefined, ['confusion'])]) }),
  'fairy-lock': () => ({ main: freshEffect('field', 'fairy_lock', 2, [make('mlab_rule_trapped')]) }),
  'freeze-dry': () => ({
    main: [make('mlab_damage', { SUPER_1: 'Water' }, { POWER: num(70) }, ['super#1']), when(landed(), [giveStatus('target', 'Frozen', 10)])],
  }),
  'scale-shot': () => ({ main: [make('mlab_multi_hit', { MIN: 2, MAX: 5, POWER: 25 }), when(landed(), [stats('user', [['Defense', -1], ['Speed', 1]])])] }),
  'sleep-powder': () => powderStatus('Asleep'),
  spore: () => powderStatus('Asleep'),
  'poison-powder': () => powderStatus('Poisoned'),
  'stun-spore': () => powderStatus('Paralyzed'),
  'sparkling-aria': () => ({ main: [damage(90), make('mlab_for_each', { GROUP: 'targets' }, { DO: body([make('mlab_cure', { WHO: 'each', STATUS: 'Burned' })]) })] }),
  'grav-apple': () => ({ main: [...powerIf(effectOn('field', 'gravity'), 120, 80), when(landed(), [stats('target', [['Defense', -1]])])] }),
  scald: () => scalding(80),
  'scorching-sands': () => scalding(70),
  'steam-eruption': () => scalding(110),
  'photon-geyser': () => ({
    main: [
      whenElse(
        compare(plug(fact('user', 'attack')), 'GT', plug(fact('user', 'sp_attack'))),
        [make('mlab_damage', { CATEGORY: 'Physical' }, { POWER: num(100) }, ['category'])],
        [make('mlab_damage', { CATEGORY: 'Special' }, { POWER: num(100) }, ['category'])],
      ),
    ],
  }),
  'wake-up-slap': () => ({
    main: [whenElse(statusIs('target', 'IS', 'Asleep'), [damage(140), when(landed(), [make('mlab_cure', { WHO: 'target', STATUS: 'Asleep' })])], [damage(70)])],
  }),
  'grass-knot': () => ({ main: byWeight([[200, 120], [100, 100], [50, 80], [25, 60], [10, 40]], 20) }),
  'high-jump-kick': () => ({ main: [damage(130), when(not(landed()), [make('mlab_message', { TEXT: '{user} kept going and crashed!' }), make('mlab_hurt', { WHO: 'user', UNIT: 'PERCENT' }, { AMOUNT: num(50) })])] }),
  'jump-kick': () => ({ main: [damage(100), when(not(landed()), [make('mlab_message', { TEXT: '{user} kept going and crashed!' }), make('mlab_hurt', { WHO: 'user', UNIT: 'PERCENT' }, { AMOUNT: num(50) })])] }),
  'shore-up': () => ({
    main: [when(compare(plug(fact('user', 'hp')), 'EQ', plug(fact('user', 'max_hp'))), [make('mlab_fail')]), whenElse(weatherIs('IS', 'Sandstorm'), [restore('user', 66.67)], [restore('user', 50)])],
  }),
  'floral-healing': () => ({ main: [whenElse(effectOn('field', 'grassy_terrain'), [restore('target', 66.67)], [restore('target', 50)])] }),
  'triple-axel': () => ({
    main: [
      make('mlab_repeat', undefined, {
        TIMES: num(3),
        DO: body([
          damage(arith('MULTIPLY', num(20), plug(make('mlab_repeat_count'), 1)), { accuracy: 90 }),
          when(either(not(landed()), make('mlab_state_is', { WHO: 'target', STATE: 'fainted' })), [make('mlab_stop')]),
        ]),
      }),
    ],
  }),
  'pollen-puff': () => ({ main: [whenElse(make('mlab_state_is', { WHO: 'target', STATE: 'ally' }), [restore('target', 50)], [damage(90)])] }),
  'flying-press': () => ({
    main: [
      whenElse(
        markHere('target', 'minimized'),
        [make('mlab_damage', { ALSO_TYPE: 'Flying' }, { POWER: num(200) }, ['also_type', 'never_miss'])],
        [make('mlab_damage', { ALSO_TYPE: 'Flying' }, { POWER: num(100) }, ['also_type'])],
      ),
    ],
  }),
  'sucker-punch': () => ({ main: [when(either(make('mlab_state_is', { WHO: 'target', STATE: 'acted' }), not(make('mlab_state_is', { WHO: 'target', STATE: 'damaging' }))), [make('mlab_fail')]), damage(70)] }),
  'electro-ball': () => ({ main: bySpeedRatio() }),
  growth: () => ({ main: [whenElse(weatherIs('IS', 'Sun'), [stats('user', [['Attack', 2], ['SpAttack', 2]])], [stats('user', [['Attack', 1], ['SpAttack', 1]])])] }),
  captivate: () => ({ main: [when(not(make('mlab_pair_is', { PAIR: 'genders' })), [make('mlab_fail')]), stats('target', [['SpAttack', -2]])] }),
  'smelling-salts': () => ({
    main: [whenElse(statusIs('target', 'IS', 'Paralyzed'), [damage(140), when(landed(), [make('mlab_cure', { WHO: 'target', STATUS: 'Paralyzed' })])], [damage(70)])],
  }),
  tailwind: () => ({ main: freshEffect('user_side', 'tailwind', 4, [make('mlab_rule_stat', { STAT: 'Speed', FACTOR: 2 })]) }),
  'cotton-spore': () => loop([when(not(make('mlab_type_is', { WHO: 'each', OP: 'IS', TYPE: 'Grass' })), [stats('each', [['Speed', -2]])])]),
  'ion-deluge': () => ({ main: freshEffect('field', 'ion_deluge', 1, [make('mlab_rule_move_type', { FROM: 'Normal', TO: 'Electric' })]) }),
  'low-kick': () => ({ main: byWeight([[200, 120], [100, 100], [50, 80], [25, 60], [10, 40]], 20) }),
  steamroller: () => ({ main: minimizedStomp() }),
  stomp: () => ({ main: minimizedStomp() }),
  'dark-void': () => ({
    main: [
      when(not(make('mlab_text_is', { WHO: 'user', WHAT: 'species', OP: 'IS', TEXT: 'darkrai' })), [make('mlab_fail')]),
      make('mlab_for_each', { GROUP: 'targets' }, { DO: body([giveStatus('each', 'Asleep')]) }),
    ],
  }),
  'crush-grip': () => ({ main: byTargetHp() }),
  'wring-out': () => ({ main: byTargetHp() }),
  hurricane: () => stormy(110, when(make('mlab_chance', { PERCENT: 30 }), [make('mlab_confuse_target')])),
  thunder: () => stormy(110, giveStatus('target', 'Paralyzed', 30)),
  twineedle: () => twoHits(25, giveStatus('target', 'Poisoned', 20)),
  'double-iron-bash': () => twoHits(60, make('mlab_flinch', { WHO: 'target', CHANCE: 30 })),
  twister: () =>
    loop([
      whenElse(make('mlab_state_is', { WHO: 'each', STATE: 'Air' }), [damage(80, { only: 'each' })], [damage(40, { only: 'each' })]),
      when(landed(), [make('mlab_flinch', { WHO: 'each', CHANCE: 20 })]),
    ]),
  roost: () => ({
    main: [
      when(compare(plug(fact('user', 'hp')), 'EQ', plug(fact('user', 'max_hp'))), [make('mlab_fail')]),
      heal(50),
      make('mlab_effect', { SCOPE: 'user', NAME: 'roosting', TURNS: 1 }, { RULES: body([make('mlab_rule_without_type', { TYPE: 'Flying' })]) }),
    ],
  }),
  blizzard: () => ({
    main: [
      whenElse(weatherIs('IS', 'Hail'), [make('mlab_damage', {}, { POWER: num(110) }, ['never_miss'])], [damage(110)]),
      make('mlab_for_each', { GROUP: 'targets' }, { DO: body([giveStatus('each', 'Frozen', 10)]) }),
    ],
  }),
  flail: () => ({ main: byLowHp() }),
  reversal: () => ({ main: byLowHp() }),
  'skull-bash': () => charging(130, [make('mlab_message', { TEXT: '{user} tucked in its head!' }), stats('user', [['Defense', 1]])]),
  'meteor-beam': () => charging(120, [stats('user', [['SpAttack', 1]]), make('mlab_message', { TEXT: '{user} is gathering space power!' })]),
  refresh: () => ({
    main: [
      when(
        not(either(statusIs('user', 'IS', 'Burned'), either(statusIs('user', 'IS', 'Poisoned'), either(statusIs('user', 'IS', 'BadlyPoisoned'), statusIs('user', 'IS', 'Paralyzed'))))),
        [make('mlab_fail')],
      ),
      make('mlab_cure', { WHO: 'user', STATUS: 'Any' }),
    ],
  }),
  dig: () => twoTurns('{user} burrowed its way under the ground!', 'Underground', [damage(80)]),
  fly: () => twoTurns('{user} flew up high!', 'Air', [damage(90)]),
  bounce: () => twoTurns('{user} sprang up!', 'Air', [damage(85), when(landed(), [giveStatus('target', 'Paralyzed', 30)])]),
  'phantom-force': () => twoTurns('{user} vanished instantly!', 'Vanished', [make('mlab_break_protect'), damage(90)]),
  'shadow-force': () => twoTurns('{user} vanished instantly!', 'Vanished', [make('mlab_break_protect'), damage(120)]),
  'razor-wind': () => twoTurns('{user} whipped up a whirlwind!', null, [damage(80, { high_crit: true })]),
  geomancy: () => twoTurns('{user} is absorbing power!', null, [stats('user', [['SpAttack', 2], ['SpDefense', 2], ['Speed', 2]])]),
  'ice-burn': () => twoTurns('{user} is charging!', null, [damage(140), when(landed(), [giveStatus('target', 'Burned', 30)])]),
  'freeze-shock': () => twoTurns('{user} is charging!', null, [damage(140), when(landed(), [giveStatus('target', 'Paralyzed', 30)])]),
  'sky-attack': () =>
    twoTurns('{user} became cloaked in a harsh light!', null, [damage(140, { high_crit: true }), when(landed(), [make('mlab_flinch', { WHO: 'target', CHANCE: 30 })])]),
  'solar-blade': () => ({
    main: [
      when(both(make('mlab_first_turn'), weatherIs('NOT', 'Sun')), [make('mlab_message', { TEXT: '{user} absorbed light!' }), forceMove(2, 'SameTarget'), make('mlab_stop')]),
      make('mlab_announce'),
      ...powerIf(both(weatherIs('NOT', 'None'), weatherIs('NOT', 'Sun')), 62, 125),
    ],
  }),
  'hyperspace-fury': () => ({
    main: [
      when(
        both(not(make('mlab_text_is', { WHO: 'user', WHAT: 'species', OP: 'IS', TEXT: 'hoopa-unbound' })), not(make('mlab_text_is', { WHO: 'user', WHAT: 'species', OP: 'IS', TEXT: 'hoopa_unbound' }))),
        [make('mlab_fail')],
      ),
      make('mlab_break_protect'),
      make('mlab_damage', {}, { POWER: num(100) }, ['through']),
      when(landed(), [stats('user', [['Defense', -1]])]),
    ],
  }),
  punishment: () => ({ main: punishment() }),
  wrap: () => binding([damage(15)]),
  clamp: () => binding([damage(35)]),
  'fire-spin': () => binding([damage(35)]),
  'sand-tomb': () => binding([damage(35)]),
  'snap-trap': () => binding([damage(35)]),
  infestation: () => binding([damage(20)]),
  'thunder-cage': () => binding([damage(80)]),
  'magma-storm': () => binding([damage(100)]),
  whirlpool: () =>
    binding([
      whenElse(
        make('mlab_state_is', { WHO: 'target', STATE: 'Underwater' }),
        [make('mlab_damage', { REACH: 'Underwater' }, { POWER: num(70) }, ['reach'])],
        [make('mlab_damage', { REACH: 'Underwater' }, { POWER: num(35) }, ['reach'])],
      ),
    ]),
  'mean-look': () => trapStatus(make('mlab_reaches_through', { WHO: 'target' })),
  block: () => trapStatus(make('mlab_reaches_through', { WHO: 'target' })),
  'spider-web': () => trapStatus(reaches()),
  'anchor-shot': () => trapAfterHit(80),
  'spirit-shackle': () => trapAfterHit(80),
  'thousand-waves': () => ({
    main: [damage(90), make('mlab_for_each', { GROUP: 'targets' }, { DO: body([when(both(reaches('each'), free('each')), [trapped('each')])]) })],
  }),
  'brick-break': () => screensDown(75),
  'psychic-fangs': () => screensDown(85),
  'super-fang': () => ({ main: [exact(half('target'))] }),
  'natures-madness': () => ({ main: [exact(half('target'))] }),
  endeavor: () => ({
    main: [
      when(compare(plug(fact('user', 'hp')), 'GTE', plug(fact('target', 'hp'))), [make('mlab_fail')]),
      exact(arith('MINUS', plug(fact('target', 'hp')), plug(fact('user', 'hp')))),
    ],
  }),
  'final-gambit': () => ({ main: [exact(fact('user', 'hp')), when(landed(), [make('mlab_faint_user')])] }),
  psywave: () => ({
    main: [
      exact(
        minMax('MAX', num(1), plug(make('mlab_round', undefined, {
          A: plug(arith('DIVIDE', plug(arith('MULTIPLY', plug(make('mlab_random', undefined, { FROM: num(50), TO: num(150) })), plug(fact('user', 'level')))), num(100))),
        }))),
      ),
    ],
  }),
  memento: () => ({ main: [unlessReached(), stats('target', [['Attack', -2], ['SpAttack', -2]]), make('mlab_faint_user')] }),
  'leech-seed': () => ({ main: [unlessReached(), when(typeIs('target', 'Grass'), [make('mlab_fail')]), when(effectOn('target', 'leech_seed'), [make('mlab_fail')]), seeded('target')] }),
  'lock-on': () => lockOn(),
  'mind-reader': () => lockOn(),
  'sappy-seed': () => ({
    main: [
      unlessReached(),
      damage(100),
      when(all(landed(), not(landed('substitute')), not(make('mlab_state_is', { WHO: 'target', STATE: 'fainted' })), not(typeIs('target', 'Grass'))), [seeded('target')]),
    ],
  }),
  'gastro-acid': () => ({ main: [unlessReached(), orFail(make('mlab_suppress_ability', { WHO: 'target' }))] }),
  decorate: () => ({ main: [unlessReached(make('mlab_reaches_through', { WHO: 'target' })), orFail(stats('target', [['Attack', 2], ['SpAttack', 2]]))] }),
  'shell-smash': () => ({ main: [orFail(stats('user', [['Defense', -1], ['SpDefense', -1], ['Attack', 2], ['SpAttack', 2], ['Speed', 2]]))] }),
  'no-retreat': () => ({
    main: [
      when(markHere('user', 'no_retreat'), [make('mlab_fail')]),
      orFail(stats('user', allStats.map((stat): [string, number] => [stat, 1]))),
      when(not(make('mlab_state_is', { WHO: 'user', STATE: 'linked_trap' })), [
        make('mlab_effect', { SCOPE: 'user', NAME: 'no_retreat' }, { RULES: body([make('mlab_rule_trapped')]) }, ['forever']),
      ]),
    ],
  }),
  'clangorous-soul': () => ({
    main: [
      when(
        either(
          compare(plug(fact('user', 'max_hp')), 'EQ', num(1)),
          compare(plug(fact('user', 'hp')), 'LTE', plug(arith('DIVIDE', plug(arith('MULTIPLY', plug(fact('user', 'max_hp')), num(33))), num(100)))),
        ),
        [make('mlab_fail')],
      ),
      orFail(stats('user', allStats.map((stat): [string, number] => [stat, 1]))),
      make('mlab_hurt', { WHO: 'user', UNIT: 'HP' }, {
        AMOUNT: plug(minMax('MAX', num(1), plug(make('mlab_round', undefined, { A: plug(arith('DIVIDE', plug(arith('MULTIPLY', plug(fact('user', 'max_hp')), num(33))), num(100))) })))),
      }),
    ],
  }),
  reflect: () => ({ main: [orFail(screen('reflect', 'Physical', true))] }),
  'light-screen': () => ({ main: [orFail(screen('light_screen', 'Special', true))] }),
  'baddy-bad': () => ({ main: [damage(80), when(landed(), [screen('reflect', 'Physical', false)])] }),
  'glitzy-glow': () => ({ main: [damage(80), when(landed(), [screen('light_screen', 'Special', false)])] }),
  'plasma-fists': () => ({
    main: [
      damage(100),
      when(landed(), [
        make('mlab_effect', { SCOPE: 'field', NAME: 'ion_deluge', TURNS: 1 }, { RULES: body([make('mlab_rule_move_type', { FROM: 'Normal', TO: 'Electric' })]) }, ['restart']),
        make('mlab_message', { TEXT: 'A deluge of ions showers the battlefield!' }),
      ]),
    ],
  }),
  'smack-down': () => ({
    main: [
      damage(50),
      when(either(not(landed()), landed('substitute')), [make('mlab_stop')]),
      make('mlab_end_effect', { NAME: 'magnet_rise', SCOPE: 'target' }),
      make('mlab_end_effect', { NAME: 'telekinesis', SCOPE: 'target' }),
      make('mlab_unhide', { WHO: 'target' }),
      make('mlab_effect', { SCOPE: 'target', NAME: 'smacked_down' }, { RULES: body([make('mlab_rule_grounded')]) }, ['forever']),
    ],
  }),
  'rapid-spin': () => ({
    main: [
      damage(50),
      when(not(landed()), [make('mlab_stop')]),
      stats('user', [['Speed', 1]]),
      make('mlab_free'),
      make('mlab_end_effect', { NAME: 'leech_seed', SCOPE: 'user' }),
      ...['spikes', 'toxic_spikes', 'stealth_rock', 'sticky_web'].map((name) => make('mlab_end_effect', { NAME: name, SCOPE: 'user_side' })),
    ],
  }),
  'heal-pulse': () => ({ main: [unlessReached(), when(compare(plug(fact('target', 'hp')), 'EQ', plug(fact('target', 'max_hp'))), [make('mlab_fail')]), restore('target', 50)] }),
  moonlight: () => sunHeal(),
  synthesis: () => sunHeal(),
  'fake-out': () => ({ main: [when(not(make('mlab_first_turn_out')), [make('mlab_fail')]), damage(40), when(landed(), [make('mlab_flinch', { WHO: 'target', CHANCE: 100 })])] }),
  'belly-drum': () => ({
    main: [
      when(
        either(
          compare(plug(fact('user', 'max_hp')), 'LTE', num(1)),
          either(
            compare(plug(fact('user', 'hp')), 'LTE', plug(arith('DIVIDE', plug(fact('user', 'max_hp')), num(2)))),
            compare(plug(make('mlab_stage', { WHO: 'user', STAT: 'Attack' })), 'GTE', num(6)),
          ),
        ),
        [make('mlab_fail')],
      ),
      make('mlab_hurt', { WHO: 'user', UNIT: 'HP' }, { AMOUNT: plug(make('mlab_round', undefined, { A: plug(arith('DIVIDE', plug(fact('user', 'max_hp')), num(2))) })) }),
      stats('user', [['Attack', 12]]),
    ],
  }),
  return: () => ({ main: byHappiness(false) }),
  'pika-papow': () => ({ main: byHappiness(false) }),
  'veevee-volley': () => ({ main: byHappiness(false) }),
  frustration: () => ({ main: byHappiness(true) }),
  // Moves that do the same to each Pokémon they are aimed at.
  'arm-thrust': () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 5, POWER: 15 })]),
  'astral-barrage': () => loop([damage(120, { only: 'each' })]),
  barrage: () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 5, POWER: 15 })]),
  'bone-rush': () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 5, POWER: 25 })]),
  bonemerang: () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 2, POWER: 50 })]),
  boomburst: () => loop([damage(140, { only: 'each' })]),
  'breaking-swipe': () => loop([damage(60, { only: 'each' }), when(make('mlab_hit_landed'), [stats('each', [['Attack', -1]])])]),
  'brutal-swing': () => loop([damage(60, { only: 'each' })]),
  bubble: () => loop([damage(40, { only: 'each' }), when(make('mlab_hit_landed'), [stats('each', [['Speed', -1]], 10)])]),
  bulldoze: () => loop([damage(60, { only: 'each' }), when(make('mlab_hit_landed'), [stats('each', [['Speed', -1]])])]),
  'bullet-seed': () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 5, POWER: 25 })]),
  'comet-punch': () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 5, POWER: 18 })]),
  confusion: () => loop([damage(50, { only: 'each' }), when(make('mlab_hit_landed'), [when(make('mlab_chance', { PERCENT: 10 }), [make('mlab_confuse_target')])])]),
  'dazzling-gleam': () => loop([damage(80, { only: 'each' })]),
  'disarming-voice': () => loop([damage(40, { only: 'each' })]),
  discharge: () => loop([damage(80, { only: 'each' }), when(make('mlab_hit_landed'), [make('mlab_status', { WHO: 'each', STATUS: 'Paralyzed', CHANCE: 30 })])]),
  'dizzy-punch': () => loop([damage(70, { only: 'each' }), when(make('mlab_hit_landed'), [when(make('mlab_chance', { PERCENT: 20 }), [make('mlab_confuse_target')])])]),
  'double-hit': () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 2, POWER: 35 })]),
  'double-slap': () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 5, POWER: 15 })]),
  'dual-chop': () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 2, POWER: 40 })]),
  'dual-wingbeat': () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 2, POWER: 40 })]),
  'dynamic-punch': () => loop([damage(100, { only: 'each' }), when(make('mlab_hit_landed'), [when(make('mlab_chance', { PERCENT: 100 }), [make('mlab_confuse_target')])])]),
  electroweb: () => loop([damage(55, { only: 'each' }), when(make('mlab_hit_landed'), [stats('each', [['Speed', -1]])])]),
  'fury-attack': () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 5, POWER: 15 })]),
  'fury-swipes': () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 5, POWER: 18 })]),
  'gear-grind': () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 2, POWER: 50 })]),
  'glacial-lance': () => loop([damage(120, { only: 'each' })]),
  glaciate: () => loop([damage(65, { only: 'each' }), when(make('mlab_hit_landed'), [stats('each', [['Speed', -1]])])]),
  growl: () => loop([stats('each', [['Attack', -1]])]),
  'heat-wave': () => loop([damage(95, { only: 'each' }), when(make('mlab_hit_landed'), [make('mlab_status', { WHO: 'each', STATUS: 'Burned', CHANCE: 10 })])]),
  howl: () => loop([stats('each', [['Attack', 1]])]),
  'hyper-voice': () => loop([damage(90, { only: 'each' })]),
  'icicle-spear': () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 5, POWER: 25 })]),
  'icy-wind': () => loop([damage(55, { only: 'each' }), when(make('mlab_hit_landed'), [stats('each', [['Speed', -1]])])]),
  'lands-wrath': () => loop([damage(90, { only: 'each' })]),
  'lava-plume': () => loop([damage(80, { only: 'each' }), when(make('mlab_hit_landed'), [make('mlab_status', { WHO: 'each', STATUS: 'Burned', CHANCE: 30 })])]),
  leer: () => loop([stats('each', [['Defense', -1]])]),
  'muddy-water': () => loop([damage(90, { only: 'each' }), when(make('mlab_hit_landed'), [stats('each', [['Accuracy', -1]], 30)])]),
  'origin-pulse': () => loop([damage(110, { only: 'each' })]),
  'petal-blizzard': () => loop([damage(90, { only: 'each' })]),
  'poison-gas': () => loop([make('mlab_status', { WHO: 'each', STATUS: 'Poisoned', CHANCE: 100 })]),
  'powder-snow': () => loop([damage(40, { only: 'each' }), when(make('mlab_hit_landed'), [make('mlab_status', { WHO: 'each', STATUS: 'Frozen', CHANCE: 10 })])]),
  'precipice-blades': () => loop([damage(120, { only: 'each' })]),
  psybeam: () => loop([damage(65, { only: 'each' }), when(make('mlab_hit_landed'), [when(make('mlab_chance', { PERCENT: 10 }), [make('mlab_confuse_target')])])]),
  'razor-leaf': () => loop([damage(55, { high_crit: true, only: 'each' })]),
  'rock-blast': () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 5, POWER: 25 })]),
  'rock-climb': () => loop([damage(90, { only: 'each' }), when(make('mlab_hit_landed'), [when(make('mlab_chance', { PERCENT: 20 }), [make('mlab_confuse_target')])])]),
  'searing-shot': () => loop([damage(100, { only: 'each' }), when(make('mlab_hit_landed'), [make('mlab_status', { WHO: 'each', STATUS: 'Burned', CHANCE: 30 })])]),
  'signal-beam': () => loop([damage(75, { only: 'each' }), when(make('mlab_hit_landed'), [when(make('mlab_chance', { PERCENT: 10 }), [make('mlab_confuse_target')])])]),
  'sludge-wave': () => loop([damage(95, { only: 'each' }), when(make('mlab_hit_landed'), [make('mlab_status', { WHO: 'each', STATUS: 'Poisoned', CHANCE: 10 })])]),
  snarl: () => loop([damage(55, { only: 'each' }), when(make('mlab_hit_landed'), [stats('each', [['SpAttack', -1]])])]),
  'spike-cannon': () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 5, POWER: 20 })]),
  'splishy-splash': () => loop([damage(90, { only: 'each' }), when(make('mlab_hit_landed'), [make('mlab_status', { WHO: 'each', STATUS: 'Paralyzed', CHANCE: 30 })])]),
  'strange-steam': () => loop([damage(90, { only: 'each' }), when(make('mlab_hit_landed'), [when(make('mlab_chance', { PERCENT: 20 }), [make('mlab_confuse_target')])])]),
  'string-shot': () => loop([stats('each', [['Speed', -2]])]),
  'struggle-bug': () => loop([damage(50, { only: 'each' }), when(make('mlab_hit_landed'), [stats('each', [['SpAttack', -1]])])]),
  supersonic: () => loop([when(make('mlab_chance', { PERCENT: 100 }), [make('mlab_confuse_target')])]),
  'sweet-kiss': () => loop([when(make('mlab_chance', { PERCENT: 100 }), [make('mlab_confuse_target')])]),
  'sweet-scent': () => loop([stats('each', [['Evasion', -2]])]),
  swift: () => loop([damage(60, { only: 'each' })]),
  'tail-slap': () => loop([make('mlab_multi_hit', { MIN: 2, MAX: 5, POWER: 25 })]),
  'tail-whip': () => loop([stats('each', [['Defense', -1]])]),
  'water-pulse': () => loop([damage(60, { only: 'each' }), when(make('mlab_hit_landed'), [when(make('mlab_chance', { PERCENT: 20 }), [make('mlab_confuse_target')])])]),

  'fiery-wrath': () => loop([damage(90, { only: 'each' }), when(make('mlab_hit_landed'), [make('mlab_flinch', { WHO: 'each', CHANCE: 20 })])]),
  'rock-slide': () => loop([damage(75, { only: 'each' }), when(make('mlab_hit_landed'), [make('mlab_flinch', { WHO: 'each', CHANCE: 30 })])]),
  'clanging-scales': () => ({
    main: [...loop([damage(110, { only: 'each' })]).main, when(make('mlab_hit_landed'), [stats('user', [['Defense', -1]])])],
  }),
  'triple-kick': () => ({
    main: [
      make('mlab_repeat', undefined, {
        TIMES: num(3),
        DO: body([
          damage(make('mlab_arith', { OP: 'MULTIPLY' }, { A: num(10), B: plug(make('mlab_repeat_count'), 1) }), { accuracy: 90 }),
          when(not(make('mlab_hit_landed')), [make('mlab_stop')]),
        ]),
      }),
    ],
  }),
};

export function sheetFromInfo(info: MoveInfo): MoveSheet {
  return {
    id: info.id,
    name: info.name,
    type: info.type,
    category: info.category as Category,
    pp: info.pp,
    accuracy: info.accuracy.kind === 'chance' ? { kind: 'chance', percent: percent(info.accuracy.value) } : { kind: info.accuracy.kind },
    priority: info.priority,
    failOnFullHp: info.fail_on_full_hp,
    usableWhileAsleep: info.usable_while_asleep,
    ...(info.usable_while_frozen ? { usableWhileFrozen: true } : {}),
    ...(info.flags.length ? { flags: [...info.flags] } : {}),
    ...(info.hits_hidden.length ? { hitsHidden: [...info.hits_hidden] } : {}),
    ...SCRIPTED[info.id]?.().sheet,
  };
}

/** Whether a move from the catalog can be opened as blocks. */
export function canOpen(info: MoveInfo): boolean {
  return !info.scripted || info.id in SCRIPTED;
}

export function blocksFromInfo(info: MoveInfo): WorkspaceState {
  if (!info.scripted) return workspaceState(info.target, info.effects.map(effectBlock));
  const authored = SCRIPTED[info.id]?.();
  if (!authored) return workspaceState(info.target, []);
  return workspaceState(info.target, authored.main, { hit: authored.hit, interrupt: authored.interrupt });
}

export function newMoveSheet(name: string, id: string): MoveSheet {
  return {
    id,
    name,
    type: 'Normal',
    category: 'Physical',
    pp: 20,
    accuracy: { kind: 'chance', percent: 100 },
    priority: 0,
    failOnFullHp: false,
    usableWhileAsleep: false,
  };
}

export function newMoveBlocks(): WorkspaceState {
  return workspaceState('Selected', [damage(40)]);
}
