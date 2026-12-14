// User-facing texts of <fayda-liveness>. English and Amharic are built in; anything can be replaced
// through `strings`. Camera errors are worded as in <fayda-capture>.

import { BUILT_IN_STRINGS, languageFor } from './strings.js';
import type { LivenessChallenge, LivenessErrorCode, LivenessHint, LivenessReason } from './types.js';

/** A large instruction and the smaller line under it. */
export type Say = readonly [title: string, body: string];

export interface LivenessStrings {
  /** Accessible name of the whole component. */
  label: string;
  /** Title in the navigation bar. */
  title: string;
  /** The description before the camera starts. */
  introBody: string;
  /** Small print under the start button. */
  privacyNote: string;
  start: string;
  starting: string;
  /** While the server works out its verdict. */
  verifying: string;
  /** Above the movements, e.g. "Step 2 of 3". `{step}` and `{total}` are replaced. */
  stepOf: string;
  /** Time left for a movement. `{seconds}` is replaced. */
  secondsLeft: string;
  /** Before the first movement: look at the camera. */
  baseline: Say;
  /** Between movements: back to the middle. */
  neutral: Say;
  /** Under a movement once it is under way. */
  keepGoing: string;
  /** Under a movement before it is under way. */
  slowly: string;
  /** The instruction for each movement. */
  challenges: Record<LivenessChallenge, string>;
  /** For a movement the server names that this table does not know. */
  anyChallenge: string;
  /** Guidance from the server: as a whole instruction, or its first part under a movement. */
  hints: Record<LivenessHint, Say>;
  /**
   * The done screen. `weak` and `mismatch` are live but not the card's person; `failed` is not live;
   * `complete` is shown instead of any of them when `showOutcome` is false.
   */
  outcomes: Record<'passed' | 'matched' | 'weak' | 'mismatch' | 'failed' | 'complete', Say>;
  /** The explanation on the done screen when the check did not pass. */
  reasons: Record<LivenessReason, string>;
  done: string;
  tryAgain: string;
  back: string;
  /** Title and explanation for each error. */
  errors: Record<LivenessErrorCode, Say>;
}

export type LivenessStringOverrides = Partial<Omit<LivenessStrings, 'challenges' | 'hints' | 'outcomes' | 'reasons' | 'errors'>> & {
  challenges?: Partial<LivenessStrings['challenges']>;
  hints?: Partial<LivenessStrings['hints']>;
  outcomes?: Partial<LivenessStrings['outcomes']>;
  reasons?: Partial<LivenessStrings['reasons']>;
  errors?: Partial<LivenessStrings['errors']>;
};

const CAMERA_ERRORS = ['INSECURE_CONTEXT', 'CAMERA_UNSUPPORTED', 'CAMERA_DENIED', 'CAMERA_NOT_FOUND', 'CAMERA_IN_USE', 'CAMERA_FAILED'] as const;

function cameraErrors(lang: 'en' | 'am'): Record<(typeof CAMERA_ERRORS)[number], Say> {
  const card = BUILT_IN_STRINGS[lang]?.errors;
  if (card === undefined) throw new Error(`no built-in strings for ${lang}`);
  return Object.fromEntries(CAMERA_ERRORS.map((code) => [code, card[code]])) as Record<(typeof CAMERA_ERRORS)[number], Say>;
}

const en: LivenessStrings = {
  label: 'Face liveness check',
  title: 'Face Verification',
  introBody: 'Take a short video selfie. You’ll be asked to move your head a few times, in an order chosen at random.',
  privacyNote: 'Frames from your camera are sent to the server for this check only.',
  start: 'Start',
  starting: 'Starting the camera',
  verifying: 'Checking',
  stepOf: 'Step {step} of {total}',
  secondsLeft: '{seconds} s',
  baseline: ['Look straight at the camera', 'Fit your face inside the oval.'],
  neutral: ['Great – now look at the camera', 'And hold still.'],
  keepGoing: 'Keep going…',
  slowly: 'Slowly, until the ring is full.',
  challenges: {
    turn_left: 'Turn your head to the left',
    turn_right: 'Turn your head to the right',
    closer: 'Move closer to the camera',
    look_up: 'Look up',
    look_down: 'Look down',
  },
  anyChallenge: 'Follow the arrows',
  hints: {
    NO_FACE: ['Show your face', 'Fit it inside the oval.'],
    ONE_FACE: ['One person only', 'Make sure no one else is in view.'],
    COME_CLOSER: ['Come a little closer', 'Your face should fill the oval.'],
    MOVE_BACK: ['Move back a little', 'Keep your whole face in view.'],
    CENTRE: ['Move into the oval', 'Centre your face.'],
    TOO_DARK: ['Find more light', 'Face a window or a lamp.'],
    DIM: ['Hold still…', 'More light would help.'],
    LOOK_STRAIGHT: ['Look straight at the camera', 'Keep your head level.'],
    HOLD_STILL: ['Hold still…', 'Just a moment.'],
    OTHER_WAY: ['The other way', 'Follow the arrows.'],
    NOT_THAT: ['Not that one', 'Follow the arrows.'],
    AGAIN: ['Look at the camera, then do it again', 'The movement has to be seen happening.'],
    ANOTHER: ['Let’s try another one', 'Get ready…'],
    HOLD: ['Hold it there', 'Almost done.'],
  },
  outcomes: {
    passed: ['Liveness Confirmed!', 'A real person was in front of the camera. You’re all set to continue.'],
    matched: ['Face Verified!', 'You’re a live person, and you match the photo on your ID card.'],
    weak: ['Face Not Verified', 'You’re live, but the match with your ID card’s photo is too weak. Try again in good light.'],
    mismatch: ['Face Doesn’t Match', 'You’re live, but you don’t match the photo on the ID card.'],
    failed: ['Not Confirmed', 'Some checks didn’t pass.'],
    complete: ['Face Check Complete', 'Thank you. We’re checking the result.'],
  },
  reasons: {
    CHALLENGE_TIMEOUT: 'Too many movements were missed. Take your time and follow the arrows.',
    NO_RETURN: 'Your face didn’t come back to the middle between movements.',
    WRONG_MOVE: 'Those weren’t the movements asked for.',
    NO_BASELINE: 'Your face wasn’t seen straight on. Try again in good light.',
    SESSION_TIMEOUT: 'That took too long.',
    NO_FACE_IN_CARD: 'No face could be found in your ID card’s photo, so you couldn’t be compared with it.',
    NOT_CONFIRMED: 'Some checks didn’t pass. Try again in good light, facing the camera.',
  },
  done: 'Continue',
  tryAgain: 'Try again',
  back: 'Back',
  errors: {
    ...cameraErrors('en'),
    SERVER_UNAVAILABLE: ['The check couldn’t start.', 'The server didn’t respond. Try again in a moment.'],
    SESSION_LOST: ['The check was interrupted.', 'The connection to the server was lost. Try again.'],
  },
};

// Amharic. Written without a native-speaker review: have one before shipping to end users.
const am: LivenessStrings = {
  label: 'የፊት ሕያውነት ማረጋገጫ',
  title: 'የፊት ማረጋገጫ',
  introBody: 'አጭር የራስ ቪዲዮ ይቅረጹ። ራስዎን ጥቂት ጊዜ እንዲያንቀሳቅሱ ይጠየቃሉ፤ ቅደም ተከተሉ በዘፈቀደ ይመረጣል።',
  privacyNote: 'የካሜራዎ ምስሎች ወደ አገልጋዩ የሚላኩት ለዚህ ማረጋገጫ ብቻ ነው።',
  start: 'ጀምር',
  starting: 'ካሜራው እየተከፈተ ነው',
  verifying: 'እየተረጋገጠ ነው',
  stepOf: 'ደረጃ {step} ከ{total}',
  secondsLeft: '{seconds} ሰከንድ',
  baseline: ['በቀጥታ ካሜራውን ይመልከቱ', 'ፊትዎን በሞላላው ቅርጽ ውስጥ ያስገቡ።'],
  neutral: ['በጣም ጥሩ – አሁን ካሜራውን ይመልከቱ', 'ሳይንቀሳቀሱ ይቆዩ።'],
  keepGoing: 'ይቀጥሉ…',
  slowly: 'ቀለበቱ እስኪሞላ ድረስ ቀስ ብለው።',
  challenges: {
    turn_left: 'ራስዎን ወደ ግራ ያዙሩ',
    turn_right: 'ራስዎን ወደ ቀኝ ያዙሩ',
    closer: 'ወደ ካሜራው ቀረብ ይበሉ',
    look_up: 'ወደ ላይ ይመልከቱ',
    look_down: 'ወደ ታች ይመልከቱ',
  },
  anyChallenge: 'ቀስቶቹን ይከተሉ',
  hints: {
    NO_FACE: ['ፊትዎን ያሳዩ', 'በሞላላው ቅርጽ ውስጥ ያስገቡት።'],
    ONE_FACE: ['አንድ ሰው ብቻ', 'ሌላ ሰው በካሜራው እይታ ውስጥ አለመኖሩን ያረጋግጡ።'],
    COME_CLOSER: ['ትንሽ ቀረብ ይበሉ', 'ፊትዎ ሞላላውን ቅርጽ መሙላት አለበት።'],
    MOVE_BACK: ['ትንሽ ወደ ኋላ ይራቁ', 'ፊትዎ ሙሉ በሙሉ እንዲታይ ያድርጉ።'],
    CENTRE: ['ወደ ሞላላው ቅርጽ ይግቡ', 'ፊትዎን መሃል ላይ ያድርጉ።'],
    TOO_DARK: ['የበለጠ ብርሃን ይፈልጉ', 'ወደ መስኮት ወይም ወደ መብራት ይዙሩ።'],
    DIM: ['ሳይንቀሳቀሱ ይቆዩ…', 'ተጨማሪ ብርሃን ቢኖር ይረዳል።'],
    LOOK_STRAIGHT: ['በቀጥታ ካሜራውን ይመልከቱ', 'ራስዎን ቀጥ አድርገው ይያዙ።'],
    HOLD_STILL: ['ሳይንቀሳቀሱ ይቆዩ…', 'ለአፍታ ብቻ።'],
    OTHER_WAY: ['በሌላኛው አቅጣጫ', 'ቀስቶቹን ይከተሉ።'],
    NOT_THAT: ['ያ አይደለም', 'ቀስቶቹን ይከተሉ።'],
    AGAIN: ['ካሜራውን ተመልክተው እንደገና ያድርጉት', 'እንቅስቃሴው ሲከናወን መታየት አለበት።'],
    ANOTHER: ['ሌላ እንሞክር', 'ይዘጋጁ…'],
    HOLD: ['እዚያው ይቆዩ', 'ሊጠናቀቅ ነው።'],
  },
  outcomes: {
    passed: ['ሕያውነት ተረጋግጧል!', 'በካሜራው ፊት እውነተኛ ሰው ነበር። መቀጠል ይችላሉ።'],
    matched: ['ፊትዎ ተረጋግጧል!', 'ሕያው ሰው ነዎት፤ በመታወቂያ ካርድዎ ላይ ካለው ፎቶም ጋር ይመሳሰላሉ።'],
    weak: ['ፊትዎ አልተረጋገጠም', 'ሕያው ነዎት፤ ነገር ግን ከመታወቂያ ካርድዎ ፎቶ ጋር ያለው መመሳሰል በጣም ደካማ ነው። በጥሩ ብርሃን እንደገና ይሞክሩ።'],
    mismatch: ['ፊትዎ አይመሳሰልም', 'ሕያው ነዎት፤ ነገር ግን በመታወቂያ ካርዱ ላይ ካለው ፎቶ ጋር አይመሳሰሉም።'],
    failed: ['አልተረጋገጠም', 'አንዳንድ ፍተሻዎች አላለፉም።'],
    complete: ['የፊት ማረጋገጫ ተጠናቋል', 'እናመሰግናለን። ውጤቱን እያረጋገጥን ነው።'],
  },
  reasons: {
    CHALLENGE_TIMEOUT: 'በጣም ብዙ እንቅስቃሴዎች ታልፈዋል። ጊዜ ወስደው ቀስቶቹን ይከተሉ።',
    NO_RETURN: 'በእንቅስቃሴዎች መካከል ፊትዎ ወደ መሃል አልተመለሰም።',
    WRONG_MOVE: 'እነዚያ የተጠየቁት እንቅስቃሴዎች አልነበሩም።',
    NO_BASELINE: 'ፊትዎ በቀጥታ አልታየም። በጥሩ ብርሃን እንደገና ይሞክሩ።',
    SESSION_TIMEOUT: 'በጣም ረጅም ጊዜ ወስዷል።',
    NO_FACE_IN_CARD: 'በመታወቂያ ካርድዎ ፎቶ ውስጥ ፊት ስላልተገኘ ከእሱ ጋር ማወዳደር አልተቻለም።',
    NOT_CONFIRMED: 'አንዳንድ ፍተሻዎች አላለፉም። ካሜራውን ተመልክተው በጥሩ ብርሃን እንደገና ይሞክሩ።',
  },
  done: 'ቀጥል',
  tryAgain: 'እንደገና ሞክር',
  back: 'ተመለስ',
  errors: {
    ...cameraErrors('am'),
    SERVER_UNAVAILABLE: ['ማረጋገጫው መጀመር አልቻለም።', 'አገልጋዩ ምላሽ አልሰጠም። ከአፍታ በኋላ እንደገና ይሞክሩ።'],
    SESSION_LOST: ['ማረጋገጫው ተቋርጧል።', 'ከአገልጋዩ ጋር ያለው ግንኙነት ተቋርጧል። እንደገና ይሞክሩ።'],
  },
};

export const BUILT_IN_LIVENESS_STRINGS: Readonly<Record<string, LivenessStrings>> = Object.freeze({ en, am });

/** Built-in texts for `lang` (`am-ET` gives Amharic, anything unknown English), with `overrides` on top. */
export function resolveLivenessStrings(lang: string | null | undefined, overrides?: LivenessStringOverrides): LivenessStrings {
  const base = BUILT_IN_LIVENESS_STRINGS[languageFor(lang)] ?? en;
  const o = overrides ?? {};
  return {
    ...base,
    ...o,
    challenges: { ...base.challenges, ...(o.challenges ?? {}) },
    hints: { ...base.hints, ...(o.hints ?? {}) },
    outcomes: { ...base.outcomes, ...(o.outcomes ?? {}) },
    reasons: { ...base.reasons, ...(o.reasons ?? {}) },
    errors: { ...base.errors, ...(o.errors ?? {}) },
  } as LivenessStrings;
}

/** Fills `{name}` placeholders. */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
}
