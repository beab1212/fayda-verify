// User-facing texts of <fayda-kyc>: the screens between and after the card scan and the face check
// (which keep their own texts). English and Amharic are built in; anything can be replaced through
// `strings`.

import type { Say } from './liveness-strings.js';
import { languageFor } from './strings.js';
import type { KycCardCode, KycOutcomeStatus } from './kyc-view.js';

export interface KycStrings {
  /** Accessible name of the whole component. */
  label: string;
  /** Title in the navigation bar. */
  title: string;
  /** The first screen: what this is, and what is needed. */
  intro: Say;
  /** The steps, as listed on the first screen. */
  steps: { card: Say; liveness: Say };
  /** Next to the consent checkbox. */
  consent: string;
  /** The link to your privacy notice (with `privacyUrl`). */
  privacyLink: string;
  fanLabel: string;
  /** Under the FAN field. */
  fanHint: string;
  fanInvalid: string;
  start: string;
  /** On the first screen when an application is already under way. */
  resume: string;
  tryAgain: string;
  done: string;
  /** Under an error that can be retried. `{n}` is replaced; `attemptLeft` is used for 1. */
  attemptsLeft: string;
  attemptLeft: string;
  checkingCard: string;
  checking: string;
  loading: string;
  /** Why a card photo was not accepted, and what to do. */
  cardErrors: Record<KycCardCode, Say>;
  /** The card's face is no longer held: scan the card again. */
  cardAgain: Say;
  /** Title of a face check to try again; the body comes from `faceReasons`. */
  faceAgain: string;
  /** What to do after a face check that did not complete, by the server's reason. */
  faceReasons: Record<string, string>;
  /** The decision. */
  outcomes: Record<KycOutcomeStatus, Say>;
  /** The body of a rejection whose reason the server gives. */
  rejectReasons: { UNDER_AGE: string; AGE_UNKNOWN: string; CARD_ATTEMPTS: string; CARD_LIMIT: string; LIVENESS_ATTEMPTS: string };
  back: string;
  errors: { offline: Say; busy: Say; failed: Say; limit: Say };
}

export type KycStringOverrides = Partial<Omit<KycStrings, 'steps' | 'cardErrors' | 'faceReasons' | 'outcomes' | 'rejectReasons' | 'errors'>> & {
  steps?: Partial<KycStrings['steps']>;
  cardErrors?: Partial<KycStrings['cardErrors']>;
  faceReasons?: Partial<KycStrings['faceReasons']>;
  outcomes?: Partial<KycStrings['outcomes']>;
  rejectReasons?: Partial<KycStrings['rejectReasons']>;
  errors?: Partial<KycStrings['errors']>;
};

const en: KycStrings = {
  label: 'Identity verification',
  title: 'Verify Your Identity',
  intro: ['Let’s verify your identity', 'It takes about two minutes. Have your Fayda ID card with you, and find a spot with good light.'],
  steps: {
    card: ['Scan your Fayda ID card', 'The back of the card, where the QR code is.'],
    liveness: ['A quick face check', 'Follow a few head movements on the screen.'],
  },
  consent: 'I agree to my Fayda ID card and my face being checked to verify my identity.',
  privacyLink: 'How we use your data',
  fanLabel: 'Your FAN',
  fanHint: 'The 16-digit Fayda number on your card.',
  fanInvalid: 'Enter the 16 digits of your FAN.',
  start: 'Start',
  resume: 'Continue',
  tryAgain: 'Try again',
  done: 'Done',
  attemptsLeft: '{n} tries left',
  attemptLeft: '1 try left',
  checkingCard: 'Verifying your card…',
  checking: 'Checking…',
  loading: 'Loading…',
  cardErrors: {
    CARD_UNREADABLE: ['We Couldn’t Read the QR Code', 'Scan the back of your card in good light, and hold it still.'],
    NOT_FAYDA: ['Not a Fayda ID Card', 'Scan the back of your Fayda card, where the QR code is.'],
    CARD_NOT_GENUINE: ['We Couldn’t Verify This Card', 'Its QR code isn’t signed by the National ID Program.'],
    CARD_EXPIRED: ['This Card Isn’t Valid Now', 'Use a Fayda ID card that is currently valid.'],
    FAN_MISMATCH: ['A Different Card', 'The FAN on this card isn’t the one we expected. Scan your own card.'],
    GENDER_MISMATCH: ['A Different Card', 'This card doesn’t match the details we have. Scan your own card.'],
    UNDER_AGE: ['You’re Not Old Enough', 'You don’t meet the minimum age.'],
  },
  cardAgain: ['Scan Your Card Again', 'For your security, we need to see your card once more before the face check.'],
  faceAgain: 'Let’s Try That Again',
  faceReasons: {
    CHALLENGE_TIMEOUT: 'Some movements were missed. Take your time and follow the arrows.',
    NO_RETURN: 'Look back at the camera between movements.',
    WRONG_MOVE: 'Do only the movement shown on the screen.',
    NO_BASELINE: 'We couldn’t see your face straight on. Try again in good light.',
    SESSION_TIMEOUT: 'The face check took too long.',
    NOT_CONFIRMED: 'We couldn’t complete the face check. Try again in good light, facing the camera.',
  },
  outcomes: {
    approved: ['You’re Verified!', 'Your identity is confirmed. You can continue.'],
    review: ['We’re Reviewing Your Details', 'We couldn’t finish verifying you automatically, so a member of our team will take a look. We’ll let you know.'],
    rejected: ['We Couldn’t Verify You', 'Your identity couldn’t be confirmed online.'],
  },
  rejectReasons: {
    UNDER_AGE: 'Your ID card shows you don’t meet the minimum age.',
    AGE_UNKNOWN: 'The date of birth on your card couldn’t be read.',
    CARD_ATTEMPTS: 'We couldn’t verify your card online. Please visit us in person with your Fayda ID.',
    CARD_LIMIT: 'This card has been used for too many verifications. Please visit us in person with your Fayda ID.',
    LIVENESS_ATTEMPTS: 'The face check didn’t succeed. Please visit us in person with your Fayda ID.',
  },
  back: 'Back',
  errors: {
    offline: ['We Can’t Reach the Server', 'Check your connection and try again.'],
    busy: ['We’re a Little Busy', 'Please try again in a moment.'],
    failed: ['Something Went Wrong', 'Please try again.'],
    limit: ['Too Many Attempts', 'You’ve started too many verifications. Please try again later.'],
  },
};

// Amharic. Written without a native-speaker review: have one before shipping to end users.
const am: KycStrings = {
  label: 'የማንነት ማረጋገጫ',
  title: 'ማንነትዎን ያረጋግጡ',
  intro: ['ማንነትዎን እናረጋግጥ', 'ሁለት ደቂቃ ያህል ይወስዳል። የፋይዳ መታወቂያ ካርድዎን ይያዙ፤ ጥሩ ብርሃን ያለበት ቦታ ይፈልጉ።'],
  steps: {
    card: ['የፋይዳ መታወቂያ ካርድዎን ይቃኙ', 'የካርዱን ጀርባ፣ የQR ኮዱ ያለበትን።'],
    liveness: ['አጭር የፊት ማረጋገጫ', 'በስክሪኑ ላይ የሚታዩትን ጥቂት የራስ እንቅስቃሴዎች ይከተሉ።'],
  },
  consent: 'ማንነቴን ለማረጋገጥ የፋይዳ መታወቂያ ካርዴና ፊቴ እንዲፈተሹ እስማማለሁ።',
  privacyLink: 'መረጃዎን እንዴት እንደምንጠቀም',
  fanLabel: 'የእርስዎ FAN',
  fanHint: 'በካርድዎ ላይ ያለው ባለ 16 አሃዝ የፋይዳ ቁጥር።',
  fanInvalid: 'የFANዎን 16 አሃዞች ያስገቡ።',
  start: 'ጀምር',
  resume: 'ቀጥል',
  tryAgain: 'እንደገና ሞክር',
  done: 'ተጠናቋል',
  attemptsLeft: '{n} ሙከራዎች ቀርተዋል',
  attemptLeft: '1 ሙከራ ቀርቷል',
  checkingCard: 'ካርድዎ እየተረጋገጠ ነው…',
  checking: 'እየተፈተሸ ነው…',
  loading: 'በመጫን ላይ…',
  cardErrors: {
    CARD_UNREADABLE: ['የQR ኮዱን ማንበብ አልቻልንም', 'የካርድዎን ጀርባ በጥሩ ብርሃን ይቃኙ፤ ሳያንቀሳቅሱ ይያዙት።'],
    NOT_FAYDA: ['የፋይዳ መታወቂያ ካርድ አይደለም', 'የQR ኮዱ ያለበትን የፋይዳ ካርድዎን ጀርባ ይቃኙ።'],
    CARD_NOT_GENUINE: ['ይህን ካርድ ማረጋገጥ አልቻልንም', 'የQR ኮዱ በብሔራዊ መታወቂያ ፕሮግራም አልተፈረመም።'],
    CARD_EXPIRED: ['ይህ ካርድ አሁን የሚሰራ አይደለም', 'አሁን የሚሰራ የፋይዳ መታወቂያ ካርድ ይጠቀሙ።'],
    FAN_MISMATCH: ['የተለየ ካርድ ነው', 'በዚህ ካርድ ላይ ያለው FAN የጠበቅነው አይደለም። የራስዎን ካርድ ይቃኙ።'],
    GENDER_MISMATCH: ['የተለየ ካርድ ነው', 'ይህ ካርድ ካለን መረጃ ጋር አይዛመድም። የራስዎን ካርድ ይቃኙ።'],
    UNDER_AGE: ['ዕድሜዎ አይፈቅድም', 'ዝቅተኛውን የዕድሜ መስፈርት አያሟሉም።'],
  },
  cardAgain: ['ካርድዎን እንደገና ይቃኙ', 'ለደህንነትዎ ሲባል፣ ከፊት ማረጋገጫው በፊት ካርድዎን አንድ ጊዜ እንደገና ማየት አለብን።'],
  faceAgain: 'እንደገና እንሞክር',
  faceReasons: {
    CHALLENGE_TIMEOUT: 'አንዳንድ እንቅስቃሴዎች ታልፈዋል። ጊዜ ወስደው ቀስቶቹን ይከተሉ።',
    NO_RETURN: 'በእንቅስቃሴዎች መካከል ወደ ካሜራው መልሰው ይመልከቱ።',
    WRONG_MOVE: 'በስክሪኑ ላይ የሚታየውን እንቅስቃሴ ብቻ ያድርጉ።',
    NO_BASELINE: 'ፊትዎን በቀጥታ ማየት አልቻልንም። በጥሩ ብርሃን እንደገና ይሞክሩ።',
    SESSION_TIMEOUT: 'የፊት ማረጋገጫው በጣም ረጅም ጊዜ ወስዷል።',
    NOT_CONFIRMED: 'የፊት ማረጋገጫውን ማጠናቀቅ አልቻልንም። ካሜራውን ተመልክተው በጥሩ ብርሃን እንደገና ይሞክሩ።',
  },
  outcomes: {
    approved: ['ማንነትዎ ተረጋግጧል!', 'ማንነትዎ ተረጋግጧል። መቀጠል ይችላሉ።'],
    review: ['መረጃዎን እየገመገምን ነው', 'ማረጋገጫውን በራስ-ሰር ማጠናቀቅ ስላልቻልን የቡድናችን አባል ይመለከተዋል። ውጤቱን እናሳውቅዎታለን።'],
    rejected: ['ማንነትዎን ማረጋገጥ አልቻልንም', 'ማንነትዎን በመስመር ላይ ማረጋገጥ አልተቻለም።'],
  },
  rejectReasons: {
    UNDER_AGE: 'መታወቂያ ካርድዎ ዝቅተኛውን የዕድሜ መስፈርት እንደማያሟሉ ያሳያል።',
    AGE_UNKNOWN: 'በካርድዎ ላይ ያለውን የትውልድ ቀን ማንበብ አልተቻለም።',
    CARD_ATTEMPTS: 'ካርድዎን በመስመር ላይ ማረጋገጥ አልቻልንም። እባክዎ የፋይዳ መታወቂያዎን ይዘው በአካል ይምጡ።',
    CARD_LIMIT: 'ይህ ካርድ ለብዙ ማረጋገጫዎች ጥቅም ላይ ውሏል። እባክዎ የፋይዳ መታወቂያዎን ይዘው በአካል ይምጡ።',
    LIVENESS_ATTEMPTS: 'የፊት ማረጋገጫው አልተሳካም። እባክዎ የፋይዳ መታወቂያዎን ይዘው በአካል ይምጡ።',
  },
  back: 'ተመለስ',
  errors: {
    offline: ['አገልጋዩን ማግኘት አልቻልንም', 'ግንኙነትዎን አረጋግጠው እንደገና ይሞክሩ።'],
    busy: ['ትንሽ ተጨናንቀናል', 'እባክዎ ከአፍታ በኋላ እንደገና ይሞክሩ።'],
    failed: ['የሆነ ችግር ተፈጥሯል', 'እባክዎ እንደገና ይሞክሩ።'],
    limit: ['በጣም ብዙ ሙከራዎች', 'በጣም ብዙ ማረጋገጫዎችን ጀምረዋል። እባክዎ ቆይተው እንደገና ይሞክሩ።'],
  },
};

export const BUILT_IN_KYC_STRINGS: Readonly<Record<string, KycStrings>> = { en, am };

/** Built-in texts for `lang`, with `overrides` applied on top. */
export function resolveKycStrings(lang: string | null | undefined, overrides?: KycStringOverrides): KycStrings {
  const base = BUILT_IN_KYC_STRINGS[languageFor(lang)] ?? en;
  const o = overrides ?? {};
  return {
    ...base,
    ...o,
    steps: { ...base.steps, ...(o.steps ?? {}) },
    cardErrors: { ...base.cardErrors, ...(o.cardErrors ?? {}) },
    faceReasons: { ...base.faceReasons, ...(o.faceReasons ?? {}) },
    outcomes: { ...base.outcomes, ...(o.outcomes ?? {}) },
    rejectReasons: { ...base.rejectReasons, ...(o.rejectReasons ?? {}) },
    errors: { ...base.errors, ...(o.errors ?? {}) },
  } as KycStrings;
}
