// תרגום לעברית של חלונית "Model": קבוצות, שמות מודלים, הערות, שמות פרמטרים והסברים.
// מחרוזת שאין לה תרגום מוצגת כמו שהיא (באנגלית), אז אפשר להוסיף כאן תרגומים בהדרגה.
const GROUPS = {
  "Image": "תמונה",
  "Tools": "כלים",
  "Video — FLUX": "וידאו — FLUX",
  "Video — Grok": "וידאו — Grok",
  "Video — people OK": "וידאו — מותר אנשים",
  "Video — references without people": "וידאו — רפרנסים בלי אנשים",
  "Voice & lip sync": "קול וסנכרון שפתיים",
};

const LABELS = {
  "ElevenLabs v3 · voice from text": "ElevenLabs v3 · קול מטקסט",
  "ElevenLabs · voice to voice": "ElevenLabs · קול לקול",
  "FLUX 3.1 Video · BFL direct (new)": "FLUX 3.1 Video · ישירות מ-BFL (חדש)",
  "Google Gemini TTS · voice from text": "Google Gemini TTS · קול מטקסט",
  "Grok Extend video · fal (xAI)": "Grok הארכת וידאו · fal (xAI)",
  "Grok Imagine 1.5 · fal (xAI)": "Grok Imagine 1.5 · fal (xAI)",
  "HappyWan · Alibaba direct (up to 45 s)": "HappyWan · ישירות מ-Alibaba (עד 45 שניות)",
  "Kling v3 Pro · fal": "Kling v3 Pro · fal",
  "MAGI-2 · EvoLink (up to 30 s, cheap)": "MAGI-2 · EvoLink (עד 30 שניות, זול)",
  "MiniMax H3 · fal (cheapest)": "MiniMax H3 · fal (הכי זול)",
  "Nano Banana 2 · fal": "Nano Banana 2 · fal",
  "Nano Banana 2.1 · fal (new)": "Nano Banana 2.1 · fal (חדש)",
  "Nano Banana 3 · Google direct (new)": "Nano Banana 3 · ישירות מ-Google (חדש)",
  "Seedance 2.0 · EvoLink (people OK · cheaper)": "Seedance 2.0 · EvoLink (מותר אנשים · זול יותר)",
  "Seedance 2.0 · ModelArk (no people · cheapest 2.0)": "Seedance 2.0 · ModelArk (בלי אנשים · הכי זול ל-2.0)",
  "Seedance 2.5 · EvoLink (people OK)": "Seedance 2.5 · EvoLink (מותר אנשים)",
  "Seedance 2.5 · ModelArk (no people · cheapest 2.5)": "Seedance 2.5 · ModelArk (בלי אנשים · הכי זול ל-2.5)",
  "Seedance 2.5 · fal (fallback, ~2× price)": "Seedance 2.5 · fal (גיבוי, בערך פי 2 במחיר)",
  "Topaz Video Upscale · fal": "Topaz שדרוג איכות וידאו · fal",
};

const PARAMS = {
  "60 fps": "60 פריימים לשנייה",
  "Add seconds": "תוספת שניות",
  "Aspect (text only)": "יחס מסך (טקסט בלבד)",
  "Aspect": "יחס מסך",
  "Audio": "סאונד",
  "Content filter": "סינון תוכן",
  "Detail level": "רמת פירוט",
  "Draft (480p preview)": "טיוטה (תצוגה מקדימה 480p)",
  "Format": "פורמט",
  "If lengths differ": "אם האורכים שונים",
  "Images as": "תמונות בתור",
  "Images": "תמונות",
  "Language": "שפה",
  "Mode": "מצב",
  "Prompt rewrite": "שכתוב הפרומפט",
  "Quality": "איכות",
  "Remove background noise": "הסרת רעשי רקע",
  "Resolution": "רזולוציה",
  "Seconds": "שניות",
  "Seed": "זרע (Seed)",
  "Similarity": "דמיון",
  "Size": "גודל",
  "Stability": "יציבות",
  "Target": "יעד",
  "Thinking": "חשיבה",
  "Tier": "דרגה",
  "Topaz model": "מודל Topaz",
  "Variant": "גרסה",
  "Voice": "קול",
};

const HELP = {
  "auto = detected from the text": "auto = זיהוי אוטומטי לפי הטקסט",
  "auto = follow the reference image (square without one)": "auto = לפי תמונת הרפרנס (ריבוע אם אין תמונה)",
  "cheap 480p preview; Final 1080p renders the same take (within 24 h)": "תצוגה מקדימה זולה ב-480p; \"Final 1080p\" יעבד את אותה לקיחה (תוך 24 שעות)",
  "cheap 480p preview; then Final 1080p renders the same take": "תצוגה מקדימה זולה ב-480p; אחר כך \"Final 1080p\" יעבד את אותה לקיחה",
  "cleans the recording before changing the voice": "מנקה את ההקלטה לפני החלפת הקול",
  "cut_off = stop at the shorter clip; loop / bounce = repeat the video; remap = retime the video to the audio": "cut_off = עצירה בקליפ הקצר; loop / bounce = חזרה על הווידאו; remap = התאמת תזמון הווידאו לאודיו",
  "empty = random": "ריק = אקראי",
  "fast = cheaper, up to 720p": "fast = זול יותר, עד 720p",
  "fast = quicker and cheaper, good for drafts": "fast = מהיר וזול יותר, מתאים לטיוטות",
  "first_frame / first_last animate from frames; reference = up to 9 images + 3 videos + 3 audio": "first_frame / first_last = הנפשה מפריימים; reference = עד 9 תמונות + 3 וידאו + 3 אודיו",
  "frame modes follow the image": "מצבי פריים עוקבים אחרי התמונה",
  "frame, extend and edit modes always follow the input": "מצבי frame, extend ו-edit תמיד עוקבים אחרי הקלט",
  "hd 720p · fhd 1080p · qhd 1440p · uhd 4K": "hd 720p · fhd 1080p · qhd 1440p · uhd 4K",
  "how closely to match the new voice": "עד כמה להתאים לקול החדש",
  "how much detail the model renders — the pixel size is set by Size": "כמה פרטים המודל מצייר — גודל הפיקסלים נקבע לפי Size",
  "ignored in edit mode (keeps the video's length)": "לא רלוונטי במצב edit (שומר על אורך הווידאו)",
  "long side ≈ 1024 / 2048 / 4096 px": "הצלע הארוכה ≈ 1024 / 2048 / 4096 פיקסלים",
  "lower = more expressive, higher = more even": "נמוך = יותר אקספרסיבי, גבוה = יותר אחיד",
  "more thinking = better prompt adherence, slightly higher cost": "יותר חשיבה = נאמנות טובה יותר לפרומפט, מעט יותר יקר",
  "off = fewer refusals, +10% price": "כבוי = פחות סירובים, +10% במחיר",
  "pro = best quality, double price": "pro = האיכות הטובה ביותר, פי 2 במחיר",
  "reference = images/videos/audio as Image 1, Video 1, Audio 1…; frames = animate from images; extend / edit = 1 video": "reference = תמונות/וידאו/אודיו בתור Image 1, Video 1, Audio 1…; frames = הנפשה מתמונות; extend / edit = וידאו אחד",
  "reference = omni reference (@Image 1…); first_frame / first_last = animate from frames": "reference = רפרנס מלא (@Image 1…); first_frame / first_last = הנפשה מפריימים",
  "reference = up to 10 images, 5 videos, 5 audio clips; first_frame / first_last = animate from frames": "reference = עד 10 תמונות, 5 וידאו, 5 קטעי אודיו; first_frame / first_last = הנפשה מפריימים",
  "reference = up to 7 images (@Image 1…); first_frame / first_last = animate from frames": "reference = עד 7 תמונות (@Image 1…); first_frame / first_last = הנפשה מפריימים",
  "reference = up to 8 images, videos or audio (image 1, video 1…); first_frame = animate one image": "reference = עד 8 תמונות, וידאו או אודיו (image 1, video 1…); first_frame = הנפשת תמונה אחת",
  "reference mode: 480p or 720p only": "מצב reference: 480p או 720p בלבד",
  "turbo = half price, no reference mode": "turbo = חצי מחיר, בלי מצב reference",
};

const NOTES = {
  "Cheapest route, native 1080p (10-bit HEVC). Refer to refs in the prompt as @Image 1, @Video 1, @Audio 1.": "המסלול הכי זול, 1080p מקורי (10-bit HEVC). בפרומפט מתייחסים לרפרנסים כ-@Image 1, @Video 1, @Audio 1.",
  "Same model via fal — use only if ModelArk is unavailable.": "אותו מודל דרך fal — להשתמש רק אם ModelArk לא זמין.",
  "Cheaper than 2.5 (1080p ≈ $0.38/s). Same @Image 1 / @Video 1 / @Audio 1 references; realistic faces are blocked like 2.5.": "זול יותר מ-2.5 (1080p ≈ ‎$0.38 לשנייה). אותם רפרנסים @Image 1 / @Video 1 / @Audio 1; פנים ריאליסטיות נחסמות כמו ב-2.5.",
  "Same Seedance 2.5 through EvoLink — try this when ModelArk refuses a reference with a person. Needs EVOLINK_API_KEY.": "אותו Seedance 2.5 דרך EvoLink — לנסות כש-ModelArk מסרב לרפרנס עם אדם. דורש EVOLINK_API_KEY.",
  "Sand AI's MAGI-2 through EvoLink: 1080p with sound, 4–30 seconds in one clip, about a tenth of the Seedance price. New model — compare quality before relying on it. Needs EVOLINK_API_KEY.": "MAGI-2 של Sand AI דרך EvoLink: 1080p עם סאונד, 4–30 שניות בקליפ אחד, בערך עשירית ממחיר Seedance. מודל חדש — כדאי להשוות איכות לפני שסומכים עליו. דורש EVOLINK_API_KEY.",
  "Seedance 2.0 through EvoLink — accepts people in references at about half the 2.5 price. Needs EVOLINK_API_KEY.": "Seedance 2.0 דרך EvoLink — מקבל אנשים ברפרנסים בבערך חצי ממחיר 2.5. דורש EVOLINK_API_KEY.",
  "With reference images → edit endpoint; without → text-to-image.": "עם תמונות רפרנס — עריכה; בלי — יצירת תמונה מטקסט.",
  "Google's newest image model (Dec 2026), called directly on the Gemini API: more precise edits of one object, better consistency and text, same price as 2.1. One image per job — use Variations for more. Needs a Gemini API key (paid tier) under Keys.": "מודל התמונות החדש ביותר של Google (דצמבר 2026), ישירות דרך Gemini API: עריכות מדויקות יותר של אובייקט אחד, עקביות וטקסט טובים יותר, באותו מחיר כמו 2.1. תמונה אחת לכל משימה — להשתמש ב-Variations לעוד. דורש מפתח Gemini API (תוכנית בתשלום) תחת Keys.",
  "Google's newest image model: stronger subject consistency, text and editing than Nano Banana 2, at about half the price.": "מודל התמונות החדש של Google: עקביות נושא, טקסט ועריכה חזקים יותר מ-Nano Banana 2, בבערך חצי מחיר.",
  "Add a start frame, and optionally an end frame — Kling animates from one to the other. No images = text to video.": "מוסיפים פריים התחלה, ואפשר גם פריים סיום — Kling מנפיש מאחד לשני. בלי תמונות = וידאו מטקסט.",
  "Generates audio natively. Frame modes use the image's aspect ratio.": "מייצר סאונד בעצמו. מצבי פריים משתמשים ביחס המסך של התמונה.",
  "Prompt is ignored. Pick a video from the library (Upscale button) or upload one.": "הפרומפט לא בשימוש. בוחרים וידאו מהספרייה (כפתור Upscale) או מעלים אחד.",
  "xAI's Grok Imagine Video 1.5 with native sound and speech, up to 15 s. Note: xAI charges even when it refuses a request.": "Grok Imagine Video 1.5 של xAI עם סאונד ודיבור מובנים, עד 15 שניות. שימו לב: xAI גובה תשלום גם כשהיא מסרבת לבקשה.",
  "Add one video (2–15 s, MP4) and describe what happens next. Returns the original with the continuation attached. xAI charges even when it refuses a request.": "מוסיפים וידאו אחד (2–15 שניות, MP4) ומתארים מה קורה אחר כך. מוחזר המקור עם ההמשך מחובר אליו. xAI גובה תשלום גם כשהיא מסרבת לבקשה.",
  "Alibaba's newest video model, straight from Alibaba Cloud (no middleman): up to 45 s with sound in one take. Needs an Alibaba Model Studio key and workspace URL under Keys.": "מודל הווידאו החדש של Alibaba, ישירות מ-Alibaba Cloud (בלי מתווך): עד 45 שניות עם סאונד בלקיחה אחת. דורש מפתח Alibaba Model Studio וכתובת workspace תחת Keys.",
  "Black Forest Labs' newest video model, straight from BFL: 5–20 s with sound, up to 8 references (images, clips, audio) or a start frame. Needs a BFL API key under Keys.": "מודל הווידאו החדש של Black Forest Labs, ישירות מ-BFL: 5–20 שניות עם סאונד, עד 8 רפרנסים (תמונות, קליפים, אודיו) או פריים התחלה. דורש מפתח BFL API תחת Keys.",
  "Type the exact words to speak (Hebrew is fine). Emotion tags like [laughs] or [whispers] work inside the text. Use the result as the audio for a lip sync.": "מקלידים את המילים המדויקות להקראה (עברית בסדר). תגיות רגש כמו [laughs] או [whispers] עובדות בתוך הטקסט. את התוצאה אפשר להשתמש כאודיו לסנכרון שפתיים.",
  "Add one audio clip of someone speaking (up to 5 minutes, Hebrew is fine). The same words, timing and emotion come back in the chosen voice. Prompt is ignored.": "מוסיפים קטע אודיו אחד של אדם מדבר (עד 5 דקות, עברית בסדר). אותן מילים, תזמון ורגש חוזרים בקול שנבחר. הפרומפט לא בשימוש.",
  "Type the exact words to speak (Hebrew is fine). Direct the delivery inside the text, e.g. \"Say warmly and slowly: …\" or [whispering], [excited].": "מקלידים את המילים המדויקות להקראה (עברית בסדר). אפשר לכוון את אופן ההגשה בתוך הטקסט, למשל \"Say warmly and slowly: …\" או [whispering], [excited].",
  "Add one video of the person and one audio clip (upload, or a voice made here → Use as reference). Prompt is ignored.": "מוסיפים וידאו אחד של האדם וקטע אודיו אחד (העלאה, או קול שנוצר כאן ← Use as reference). הפרומפט לא בשימוש.",
};

const STATUS = { queued: "בתור", submitting: "נשלח", running: "רץ", downloading: "מוריד", done: "הושלם", failed: "נכשל", canceled: "בוטל", cancelled: "בוטל" };
export const heStatus = (s) => STATUS[s] ?? s;
export const heGroup = (s) => GROUPS[s] ?? s;
export const heLabel = (s) => LABELS[s] ?? s;
export const heParam = (s) => PARAMS[s] ?? s;
export const heHelp = (s) => HELP[s] ?? s;
export const heNote = (s) => NOTES[s] ?? s;
export const heRefKind = (k) => ({ image: "תמונות", video: "וידאו", audio: "אודיו" })[k] ?? k;

// Aspect ratios say what they are for: wide = computer screen, tall = phone.
const RATIO_NAMES = { "16:9": "מסך מחשב / טלוויזיה", "9:16": "טלפון (סטוריז, ריל)", "1:1": "ריבוע", "4:3": "מסך קלאסי", "3:4": "לאורך קלאסי", "21:9": "קולנועי רחב" };
export function heOption(value) {
  const v = String(value);
  if (v === "adaptive") return "adaptive · לפי התמונה";
  if (v === "auto") return "auto · אוטומטי";
  const m = v.match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
  if (!m) return v;
  const [w, h] = [Number(m[1]), Number(m[2])];
  const kind = RATIO_NAMES[v] || (w > h ? "לרוחב" : w < h ? "לאורך" : "ריבוע");
  return `${v} · ${kind}`;
}
