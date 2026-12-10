// User-facing texts. English and Amharic are built in; anything can be replaced through `strings`.

import type { CaptureErrorCode, HintCode } from './types.js';

export interface Strings {
  /** Accessible name of the whole component. */
  label: string;
  /** Title in the navigation bar. */
  title: string;
  /** The description before the camera starts. */
  introBody: string;
  /** Small print under the controls before the camera starts. */
  privacyNote: string;
  startCamera: string;
  /** Accessible name of the shutter while it captures by itself. */
  capturing: string;
  uploadPhoto: string;
  starting: string;
  processing: string;
  verifying: string;
  /** The description while scanning, one sentence or two per piece of guidance. */
  hints: Record<HintCode, string>;
  reviewBody: string;
  reviewQr: string;
  reviewVerified: string;
  reviewUnverified: string;
  retake: string;
  usePhoto: string;
  doneTitle: string;
  doneBody: string;
  doneTitleUnverified: string;
  doneBodyUnverified: string;
  done: string;
  back: string;
  torchOn: string;
  torchOff: string;
  switchCamera: string;
  tryAgain: string;
  /** Added to an error's explanation when uploading a photo is offered. */
  orUpload: string;
  /** Title and explanation for each error. */
  errors: Record<CaptureErrorCode, readonly [title: string, body: string]>;
}

export type StringOverrides = Partial<Omit<Strings, 'hints' | 'errors'>> & {
  hints?: Partial<Strings['hints']>;
  errors?: Partial<Strings['errors']>;
};

const en: Strings = {
  label: 'Fayda ID card scanner',
  title: 'ID Card Verification',
  introBody: 'Scan the back of your Fayda ID, where the QR code is. The photo is taken automatically, or upload one from your library.',
  privacyNote: 'The picture is checked on this device and is not sent until you choose Use Photo.',
  startCamera: 'Start camera',
  capturing: 'Capturing automatically',
  uploadPhoto: 'Upload a photo',
  starting: 'Starting the camera',
  processing: 'Checking the photo',
  verifying: 'Verifying',
  hints: {
    searching: 'Hold the back of your ID card inside the frame so the QR code is clearly visible.',
    'show-qr-side': 'Turn the card over. The QR code is on the back of your ID card.',
    'too-dark': 'It’s too dark here. Move somewhere brighter, or turn on the light.',
    'move-closer': 'Move the card closer. The QR code is too small to read.',
    'keep-in-frame': 'Keep the whole card inside the frame.',
    'hold-steady': 'Hold still – the photo is being taken.',
    reading: 'Hold still – reading the QR code.',
    'not-fayda': 'This QR code doesn’t belong to a Fayda ID card.',
    'signature-invalid': 'This card’s QR code couldn’t be verified.',
    captured: 'Got it.',
  },
  reviewBody: 'Check that the card is sharp and the QR code is fully visible.',
  reviewQr: 'QR code read',
  reviewVerified: 'Signature verified',
  reviewUnverified: 'Signature not verified',
  retake: 'Retake',
  usePhoto: 'Use Photo',
  doneTitle: 'Verification Successful!',
  doneBody: 'Your ID card’s QR code was read and its signature checked. You’re all set to continue.',
  doneTitleUnverified: 'ID Card Captured',
  doneBodyUnverified: 'The QR code was read, but its signature couldn’t be verified on this device.',
  done: 'Done',
  back: 'Back',
  torchOn: 'Turn the light on',
  torchOff: 'Turn the light off',
  switchCamera: 'Switch camera',
  tryAgain: 'Try again',
  orUpload: 'You can also upload a photo.',
  errors: {
    INSECURE_CONTEXT: ['The camera isn’t available here.', 'Browsers only allow the camera on secure (HTTPS) pages.'],
    CAMERA_UNSUPPORTED: ['This browser can’t use the camera.', 'Try a current version of Chrome, Safari or Firefox.'],
    CAMERA_DENIED: ['Camera access is blocked.', 'Allow camera access for this site in your browser settings, then try again.'],
    CAMERA_NOT_FOUND: ['No camera was found.', 'Connect a camera, then try again.'],
    CAMERA_IN_USE: ['The camera is busy.', 'Close other apps that use the camera, then try again.'],
    CAMERA_FAILED: ['The camera couldn’t start.', 'Try again in a moment.'],
    ENGINE_FAILED: ['The scanner couldn’t start.', 'Reload the page and try again.'],
    PHOTO_UNREADABLE: ['That file couldn’t be opened.', 'Choose a JPEG or PNG photo.'],
    NO_QR_IN_PHOTO: ['No Fayda QR code in that photo.', 'Use a sharp photo of the back of the card, where the QR code is.'],
    SIGNATURE_INVALID: ['This card couldn’t be verified.', 'The signature in its QR code isn’t valid, so the photo wasn’t accepted.'],
  },
};

// Amharic. Written without a native-speaker review: have one before shipping to end users.
const am: Strings = {
  label: 'የፋይዳ መታወቂያ ካርድ መቃኛ',
  title: 'የመታወቂያ ማረጋገጫ',
  introBody: 'QR ኮዱ ያለበትን የፋይዳ መታወቂያዎን ጀርባ ይቃኙ። ፎቶው በራሱ ይነሳል፤ ወይም ከስልክዎ ፎቶ ይጫኑ።',
  privacyNote: 'ምስሉ የሚመረመረው በዚህ መሣሪያ ላይ ነው፤ «ፎቶውን ተጠቀም» እስኪመርጡ ድረስ አይላክም።',
  startCamera: 'ካሜራውን ክፈት',
  capturing: 'በራሱ እያነሳ ነው',
  uploadPhoto: 'ፎቶ ጫን',
  starting: 'ካሜራው እየተከፈተ ነው',
  processing: 'ፎቶው እየተመረመረ ነው',
  verifying: 'እየተረጋገጠ ነው',
  hints: {
    searching: 'QR ኮዱ በግልጽ እንዲታይ የመታወቂያዎን ጀርባ በፍሬሙ ውስጥ ይያዙ።',
    'show-qr-side': 'ካርዱን ይገልብጡ። QR ኮዱ በመታወቂያው ጀርባ ላይ ነው።',
    'too-dark': 'እዚህ በጣም ጨልሟል። ብርሃን ወዳለበት ይሂዱ ወይም መብራቱን ያብሩ።',
    'move-closer': 'ካርዱን ቀረብ ያድርጉ። QR ኮዱ ለመነበብ በጣም ትንሽ ነው።',
    'keep-in-frame': 'ካርዱን ሙሉ በሙሉ በፍሬሙ ውስጥ ያቆዩ።',
    'hold-steady': 'ሳያንቀሳቅሱ ይያዙ – ፎቶው እየተነሳ ነው።',
    reading: 'ሳያንቀሳቅሱ ይያዙ – QR ኮዱ እየተነበበ ነው።',
    'not-fayda': 'ይህ QR ኮድ የፋይዳ መታወቂያ አይደለም።',
    'signature-invalid': 'የዚህ ካርድ QR ኮድ ሊረጋገጥ አልቻለም።',
    captured: 'ተነስቷል።',
  },
  reviewBody: 'ካርዱ ጥርት ብሎ እና QR ኮዱ ሙሉ በሙሉ መታየቱን ያረጋግጡ።',
  reviewQr: 'QR ኮዱ ተነቧል',
  reviewVerified: 'ፊርማው ተረጋግጧል',
  reviewUnverified: 'ፊርማው አልተረጋገጠም',
  retake: 'እንደገና አንሳ',
  usePhoto: 'ፎቶውን ተጠቀም',
  doneTitle: 'ማረጋገጫው ተሳክቷል!',
  doneBody: 'የመታወቂያዎ QR ኮድ ተነቧል፤ ፊርማውም ተረጋግጧል። መቀጠል ይችላሉ።',
  doneTitleUnverified: 'መታወቂያው ተነስቷል',
  doneBodyUnverified: 'QR ኮዱ ተነቧል፤ ፊርማው ግን በዚህ መሣሪያ ላይ ሊረጋገጥ አልቻለም።',
  done: 'ተጠናቋል',
  back: 'ተመለስ',
  torchOn: 'መብራቱን አብራ',
  torchOff: 'መብራቱን አጥፋ',
  switchCamera: 'ካሜራ ቀይር',
  tryAgain: 'እንደገና ሞክር',
  orUpload: 'በምትኩ ፎቶ መጫንም ይችላሉ።',
  errors: {
    INSECURE_CONTEXT: ['ካሜራው እዚህ አይገኝም።', 'አሳሾች ካሜራን የሚፈቅዱት በአስተማማኝ (HTTPS) ገጾች ላይ ብቻ ነው።'],
    CAMERA_UNSUPPORTED: ['ይህ አሳሽ ካሜራን መጠቀም አይችልም።', 'የቅርብ ጊዜ የChrome፣ Safari ወይም Firefox ስሪት ይሞክሩ።'],
    CAMERA_DENIED: ['የካሜራ ፈቃድ ተከልክሏል።', 'በአሳሽዎ ቅንብሮች ውስጥ ለዚህ ገጽ የካሜራ ፈቃድ ሰጥተው እንደገና ይሞክሩ።'],
    CAMERA_NOT_FOUND: ['ካሜራ አልተገኘም።', 'ካሜራ አገናኝተው እንደገና ይሞክሩ።'],
    CAMERA_IN_USE: ['ካሜራው በሥራ ላይ ነው።', 'ካሜራውን የሚጠቀሙ ሌሎች መተግበሪያዎችን ዘግተው እንደገና ይሞክሩ።'],
    CAMERA_FAILED: ['ካሜራው መከፈት አልቻለም።', 'ከአፍታ በኋላ እንደገና ይሞክሩ።'],
    ENGINE_FAILED: ['መቃኛው መጀመር አልቻለም።', 'ገጹን እንደገና ጭነው ይሞክሩ።'],
    PHOTO_UNREADABLE: ['ያ ፋይል ሊከፈት አልቻለም።', 'JPEG ወይም PNG ፎቶ ይምረጡ።'],
    NO_QR_IN_PHOTO: ['በዚያ ፎቶ ውስጥ የፋይዳ QR ኮድ የለም።', 'QR ኮዱ ያለበትን የካርዱን ጀርባ የሚያሳይ ጥርት ያለ ፎቶ ይጠቀሙ።'],
    SIGNATURE_INVALID: ['ይህ ካርድ ሊረጋገጥ አልቻለም።', 'በQR ኮዱ ውስጥ ያለው ፊርማ ትክክል ስላልሆነ ፎቶው ተቀባይነት አላገኘም።'],
  },
};

export const BUILT_IN_STRINGS: Readonly<Record<string, Strings>> = Object.freeze({ en, am });

/** The built-in language for a BCP 47 tag (`am-ET` gives Amharic), English when there is none. */
export function languageFor(tag: string | null | undefined): string {
  const base = (tag ?? '').trim().toLowerCase().split(/[-_]/)[0] ?? '';
  return base in BUILT_IN_STRINGS ? base : 'en';
}

/** Built-in texts for `lang`, with `overrides` applied on top. */
export function resolveStrings(lang: string | null | undefined, overrides?: StringOverrides): Strings {
  const base = BUILT_IN_STRINGS[languageFor(lang)] ?? en;
  const o = overrides ?? {};
  return { ...base, ...o, hints: { ...base.hints, ...(o.hints ?? {}) }, errors: { ...base.errors, ...(o.errors ?? {}) } } as Strings;
}
