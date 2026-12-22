// מדריכי השטח (הבעלים 16.12.2026: "לעדכן את הוראות ההפעלה של האתר, לכל התפקידים הקיימים ... לפי שימוש אמיתי יומיומי"; התוכנית שאושרה:
// 13 מדריכים, כאן 6 מדריכי השטח). מקור אחד לכל השפות: כל טקסט הוא { he, en, th, hi } (מדריך שאין לו שפה — בלי המפתח שלה).
// [[key]] = שם הכפתור כמו במסך, מספר השפה של האתר (src/lib/i18n/<lang>.ts), כדי שהמילה במדריך תהיה בדיוק המילה בכפתור.
// {{center:id}} = שם התחנה בשפה. img = צילום מ־_test/e2e/field-shots.mjs (public/guide/img/field/<lang>/<img>.png).
// הבנייה: E2E_PORT=8099 node scripts/guide/field/build.mjs [audience...] → public/guide/<audience>.<lang>.html + .pdf, כרטיסי התחנות
// public/guide/card-<center>.<lang>.pdf, ו־src/lib/mes/rules/field-guides.json (השמות והפרקים, למרכז ההדרכה ולכפתור העזרה).

/** ארבע שפות המסכים של העובדים */
export const ALL = ["he", "en", "th", "hi"];

// ─── פרקים משותפים ───────────────────────────────────────────────────────────

const punch = {
  id: "punch",
  img: "punch-gate",
  title: {
    he: "החתמת שעון וכניסה לאתר",
    en: "Clocking in and signing in",
    th: "ลงเวลาเข้างานและเข้าสู่ระบบ",
    hi: "हाज़िरी लगाना और साइन इन",
  },
  lead: {
    he: "מחתימים בטלפון שלך, בסריקת הברקוד שעל מסך השעון בכניסה. במפעל שהדליק את זה, האתר נפתח רק אחרי החתמת כניסה.",
    en: "You clock in with your own phone, by scanning the code on the clock screen at the entrance. Where the plant turned it on, the site opens only after you clock in.",
    th: "ลงเวลาด้วยโทรศัพท์ของคุณเอง โดยสแกนโค้ดบนจอนาฬิกาที่ทางเข้า ถ้าโรงงานเปิดใช้ ระบบจะเปิดให้ใช้งานหลังลงเวลาเข้างานแล้วเท่านั้น",
    hi: "हाज़िरी अपने फ़ोन से लगती है: प्रवेश द्वार पर घड़ी की स्क्रीन वाला कोड स्कैन करें। जिस प्लांट में यह चालू है, वहाँ साइट केवल प्रवेश की हाज़िरी के बाद खुलती है।",
  },
  steps: [
    {
      he: "בכניסה: פותחים את המצלמה של הטלפון וסורקים את הברקוד שעל מסך השעון.",
      en: "At the entrance: open the phone camera and scan the code on the clock screen.",
      th: "ที่ทางเข้า: เปิดกล้องโทรศัพท์แล้วสแกนโค้ดบนจอนาฬิกา",
      hi: "प्रवेश पर: फ़ोन का कैमरा खोलें और घड़ी की स्क्रीन पर कोड स्कैन करें।",
    },
    {
      he: "נפתח מסך עם השם שלך. לוחצים [[att.punch.goIn]] (ביציאה: [[att.punch.goOut]]). הטלפון מבקש פנים, טביעת אצבע או קוד מסך.",
      en: "A screen with your name opens. Press [[att.punch.goIn]] (when leaving: [[att.punch.goOut]]). The phone asks for your face, fingerprint or screen code.",
      th: "จะเปิดหน้าจอที่มีชื่อของคุณ กด [[att.punch.goIn]] (ตอนออก: [[att.punch.goOut]]) โทรศัพท์จะขอใบหน้า ลายนิ้วมือ หรือรหัสหน้าจอ",
      hi: "आपके नाम वाली स्क्रीन खुलती है। [[att.punch.goIn]] दबाएँ (जाते समय: [[att.punch.goOut]])। फ़ोन चेहरा, फ़िंगरप्रिंट या स्क्रीन कोड माँगता है।",
    },
    {
      he: "כבר בתוך האתר? הכפתור [[att.scanClock]] בראש כל מסך פותח את המצלמה לאותה סריקה.",
      en: "Already in the site? The [[att.scanClock]] button at the top of every screen opens the camera for the same scan.",
      th: "อยู่ในระบบแล้ว? ปุ่ม [[att.scanClock]] ด้านบนของทุกหน้าจอจะเปิดกล้องเพื่อสแกนแบบเดียวกัน",
      hi: "पहले से साइट में हैं? हर स्क्रीन के ऊपर [[att.scanClock]] बटन उसी स्कैन के लिए कैमरा खोलता है।",
    },
  ],
  rules: [
    {
      he: "החתמת יציאה מנתקת את הטלפון שלך מהאתר. במפעל שהדליק כניסה מהשעון, מחשב אחר שמחובר בשמך שואל אם להישאר מחובר, ובלי תשובה תוך 5 דקות הוא מתנתק.",
      en: "Clocking out signs your phone out of the site. Where the plant requires the clock for sign-in, another computer signed in under your name asks whether to stay signed in, and with no answer within 5 minutes it signs out.",
      th: "การลงเวลาออกจะออกจากระบบในโทรศัพท์ของคุณ ถ้าโรงงานเปิดใช้การเข้าระบบผ่านนาฬิกา คอมพิวเตอร์เครื่องอื่นที่เข้าระบบด้วยชื่อคุณจะถามว่าจะอยู่ในระบบต่อไหม ถ้าไม่ตอบภายใน 5 นาทีจะออกจากระบบ",
      hi: "बाहर की हाज़िरी आपके फ़ोन को साइट से साइन आउट करती है। जिस प्लांट में साइन इन घड़ी से जुड़ा है, वहाँ आपके नाम से जुड़ा दूसरा कंप्यूटर पूछता है कि जुड़ा रहे या नहीं; 5 मिनट में जवाब न मिले तो साइन आउट हो जाता है।",
    },
  ],
  trouble: [
    [
      {
        he: "[[gate.notInTitle]]",
        en: "[[gate.notInTitle]]",
        th: "[[gate.notInTitle]]",
        hi: "[[gate.notInTitle]]",
      },
      {
        he: "מחתימים כניסה בשעון ולוחצים [[gate.notInContinue]]. השעון לא עובד? המנהל פותח לך כניסה ידנית.",
        en: "Clock in at the clock and press [[gate.notInContinue]]. Clock not working? Your manager opens access for you by hand.",
        th: "ลงเวลาเข้าที่นาฬิกาแล้วกด [[gate.notInContinue]] นาฬิกาเสีย? ผู้จัดการจะเปิดสิทธิ์ให้คุณเอง",
        hi: "घड़ी पर प्रवेश की हाज़िरी लगाएँ और [[gate.notInContinue]] दबाएँ। घड़ी काम नहीं कर रही? मैनेजर आपके लिए हाथ से प्रवेश खोलता है।",
      },
    ],
    [
      {
        he: "שכחתי להחתים",
        en: "I forgot to clock in or out",
        th: "ลืมลงเวลา",
        hi: "हाज़िरी लगाना भूल गया",
      },
      {
        he: "לא מתקנים לבד. אומרים למנהל האדמיניסטרציה, והוא מתקן את השעה עם סיבה.",
        en: "Don't fix it yourself. Tell the office manager, who corrects the time with a reason.",
        th: "อย่าแก้เอง แจ้งผู้จัดการสำนักงาน เขาจะแก้เวลาพร้อมเหตุผล",
        hi: "ख़ुद ठीक न करें। ऑफ़िस मैनेजर को बताएँ, वह कारण लिखकर समय ठीक करता है।",
      },
    ],
  ],
};

const enroll = {
  id: "enroll",
  title: {
    he: "רישום הטלפון (פעם אחת)",
    en: "Registering your phone (once)",
    th: "ลงทะเบียนโทรศัพท์ (ครั้งเดียว)",
    hi: "फ़ोन पंजीकरण (एक बार)",
  },
  lead: {
    he: "לפני ההחתמה הראשונה הטלפון נרשם על שמך. המנהל מראה לך קוד רישום, ואתה סורק אותו.",
    en: "Before the first punch your phone is registered to your name. The manager shows you a registration code and you scan it.",
    th: "ก่อนลงเวลาครั้งแรก โทรศัพท์ต้องลงทะเบียนในชื่อของคุณ ผู้จัดการจะแสดงโค้ดลงทะเบียนให้คุณสแกน",
    hi: "पहली हाज़िरी से पहले फ़ोन आपके नाम पर पंजीकृत होता है। मैनेजर पंजीकरण कोड दिखाता है और आप उसे स्कैन करते हैं।",
  },
  steps: [
    {
      he: "סורקים את הקוד שהמנהל מראה. נפתח [[att.enroll.title]].",
      en: "Scan the code the manager shows. [[att.enroll.title]] opens.",
      th: "สแกนโค้ดที่ผู้จัดการแสดง หน้า [[att.enroll.title]] จะเปิดขึ้น",
      hi: "मैनेजर का दिखाया कोड स्कैन करें। [[att.enroll.title]] खुलता है।",
    },
    {
      he: "לא חובה: נייד או מייל, לאן לשלוח לך את דוח השעות החודשי.",
      en: "Optional: a mobile number or email for your monthly hours report.",
      th: "ไม่บังคับ: เบอร์มือถือหรืออีเมล สำหรับส่งรายงานชั่วโมงทำงานรายเดือน",
      hi: "वैकल्पिक: मासिक घंटों की रिपोर्ट के लिए मोबाइल नंबर या ईमेल।",
    },
    {
      he: "לוחצים [[att.enroll.go]]. הטלפון מבקש פנים, טביעת אצבע או קוד מסך. הם נשארים בטלפון ולא נשלחים למפעל.",
      en: "Press [[att.enroll.go]]. The phone asks for your face, fingerprint or screen code. They stay on the phone and are never sent to the plant.",
      th: "กด [[att.enroll.go]] โทรศัพท์จะขอใบหน้า ลายนิ้วมือ หรือรหัสหน้าจอ ข้อมูลนี้อยู่ในโทรศัพท์เท่านั้น ไม่ส่งไปที่โรงงาน",
      hi: "[[att.enroll.go]] दबाएँ। फ़ोन चेहरा, फ़िंगरप्रिंट या स्क्रीन कोड माँगता है। ये फ़ोन में ही रहते हैं, प्लांट को नहीं भेजे जाते।",
    },
  ],
  rules: [
    {
      he: "טלפון חדש? מבקשים מהמנהל קוד רישום חדש. רק הטלפון הרשום מחתים בשמך.",
      en: "New phone? Ask the manager for a new registration code. Only the registered phone can clock you in.",
      th: "เปลี่ยนโทรศัพท์? ขอโค้ดลงทะเบียนใหม่จากผู้จัดการ เฉพาะโทรศัพท์ที่ลงทะเบียนเท่านั้นที่ลงเวลาในชื่อคุณได้",
      hi: "नया फ़ोन? मैनेजर से नया पंजीकरण कोड माँगें। केवल पंजीकृत फ़ोन ही आपके नाम से हाज़िरी लगा सकता है।",
    },
  ],
};

const lang = {
  id: "start",
  img: "centers",
  title: {
    he: "לפני הכל: כניסה ושפה",
    en: "First: signing in and language",
    th: "เริ่มต้น: เข้าสู่ระบบและภาษา",
    hi: "सबसे पहले: साइन इन और भाषा",
  },
  lead: {
    he: "נכנסים עם שם המשתמש והסיסמה שקיבלת מהמנהל. רואים רק את המכונות שלך.",
    en: "Sign in with the user name and password your manager gave you. You see only your own machines.",
    th: "เข้าสู่ระบบด้วยชื่อผู้ใช้และรหัสผ่านที่ผู้จัดการให้ คุณจะเห็นเฉพาะเครื่องของคุณ",
    hi: "मैनेजर से मिले यूज़र नाम और पासवर्ड से साइन इन करें। आपको केवल अपनी मशीनें दिखती हैं।",
  },
  steps: [
    {
      he: "בוחרים שפה ברשימה [[shell.lang]] בראש המסך: עברית, English, ไทย, हिन्दी. הבחירה נשמרת לך.",
      en: "Pick your language in the [[shell.lang]] list at the top: עברית, English, ไทย, हिन्दी. Your choice is saved.",
      th: "เลือกภาษาในรายการ [[shell.lang]] ด้านบน: עברית, English, ไทย, हिन्दी ระบบจะจำไว้ให้",
      hi: "ऊपर [[shell.lang]] सूची से भाषा चुनें: עברית, English, ไทย, हिन्दी। आपकी पसंद सहेजी जाती है।",
    },
    {
      he: "המסך הראשון: התחנות והמכונות שלך. לוחצים על המכונה שעליה עובדים.",
      en: "The first screen shows your stations and machines. Press the machine you work on.",
      th: "หน้าจอแรกแสดงสถานีและเครื่องของคุณ กดเครื่องที่คุณทำงาน",
      hi: "पहली स्क्रीन पर आपके स्टेशन और मशीनें हैं। जिस मशीन पर काम कर रहे हैं उसे दबाएँ।",
    },
    {
      he: "לא רואים מכונה שצריך? רק המנהל משייך מכונות לעובד.",
      en: "A machine you need is missing? Only the manager assigns machines to a worker.",
      th: "ไม่เห็นเครื่องที่ต้องใช้? มีแค่ผู้จัดการที่กำหนดเครื่องให้พนักงานได้",
      hi: "ज़रूरी मशीन नहीं दिख रही? केवल मैनेजर ही कर्मचारी को मशीन देता है।",
    },
  ],
};

const trouble = {
  id: "trouble",
  title: {
    he: "כשמשהו לא עובד",
    en: "When something doesn't work",
    th: "เมื่อมีบางอย่างไม่ทำงาน",
    hi: "जब कुछ काम न करे",
  },
  lead: {
    he: "כל הודעה במסך אומרת מה לא בסדר ומה עושים. טעית? לא מנסים לתקן לבד: קוראים למנהל, וכל לחיצה רשומה ואפשר לבטל אותה.",
    en: "Every message on the screen says what is wrong and what to do. Made a mistake? Don't try to fix it alone: call the manager. Every press is recorded and can be undone.",
    th: "ทุกข้อความบนจอบอกว่าผิดอะไรและต้องทำอย่างไร ทำผิด? อย่าพยายามแก้เอง เรียกผู้จัดการ ทุกการกดถูกบันทึกไว้และยกเลิกได้",
    hi: "स्क्रीन का हर संदेश बताता है कि क्या ग़लत है और क्या करना है। ग़लती हुई? अकेले ठीक करने की कोशिश न करें: मैनेजर को बुलाएँ। हर दबाव दर्ज होता है और रद्द हो सकता है।",
  },
};

// ─── עובד תחנה ───────────────────────────────────────────────────────────────

const queue = {
  id: "queue",
  img: "queue",
  title: {
    he: "התור של המכונה",
    en: "Your machine's queue",
    th: "คิวงานของเครื่อง",
    hi: "मशीन की कतार",
  },
  lead: {
    he: "התור מראה את הפקעות שממתינות בתחנה, לפי תאריך אספקה. נכנסים לפקע בלחיצה על השורה או בסריקת השלט.",
    en: "The queue shows the jobs waiting at the station, by delivery date. Open a job by pressing its row or scanning its sign.",
    th: "คิวแสดงงานที่รออยู่ที่สถานี เรียงตามวันส่งของ เปิดงานโดยกดที่แถวหรือสแกนป้าย",
    hi: "कतार में स्टेशन पर इंतज़ार कर रहे जॉब डिलीवरी तारीख़ के क्रम में दिखते हैं। पंक्ति दबाकर या साइन स्कैन करके जॉब खोलें।",
  },
  steps: [
    {
      he: "סורקים את הברקוד שעל השלט של המשטח ([[queue.scan]]), או מחפשים לפי פקע, לקוח או מק״ט.",
      en: "Scan the barcode on the pallet sign ([[queue.scan]]), or search by job, customer or item code.",
      th: "สแกนบาร์โค้ดบนป้ายพาเลท ([[queue.scan]]) หรือค้นหาด้วยเลขงาน ลูกค้า หรือรหัสสินค้า",
      hi: "पैलेट साइन का बारकोड स्कैन करें ([[queue.scan]]), या जॉब, ग्राहक या आइटम कोड से खोजें।",
    },
    {
      he: "כמה משטחים של אותה פקע ממתינים? המסך שואל איזה משטח בידיים שלך.",
      en: "Several pallets of the same job waiting? The screen asks which pallet is in your hands.",
      th: "มีหลายพาเลทของงานเดียวกันรออยู่? หน้าจอจะถามว่าคุณถือพาเลทไหนอยู่",
      hi: "एक ही जॉब के कई पैलेट इंतज़ार में हैं? स्क्रीन पूछती है कि आपके हाथ में कौन सा पैलेट है।",
    },
  ],
  rules: [
    {
      he: "סרקת פקע שלא בתור שלך? ההודעה אומרת איפה היא עכשיו. [[queue.notReleased]] = מנהל הייצור עוד לא שחרר אותה לרצפה.",
      en: "Scanned a job that isn't in your queue? The message says where it is now. [[queue.notReleased]] = the production manager has not released it to the floor yet.",
      th: "สแกนงานที่ไม่อยู่ในคิวของคุณ? ข้อความจะบอกว่าตอนนี้งานอยู่ที่ไหน [[queue.notReleased]] = ผู้จัดการผลิตยังไม่ปล่อยงานลงพื้นที่ผลิต",
      hi: "ऐसा जॉब स्कैन किया जो आपकी कतार में नहीं है? संदेश बताता है कि वह अभी कहाँ है। [[queue.notReleased]] = प्रोडक्शन मैनेजर ने अभी फ़्लोर पर रिलीज़ नहीं किया।",
    },
  ],
};

const station = {
  id: "station",
  img: "station",
  title: {
    he: "עבודה על פקע: מ־SETUP ועד סוף",
    en: "Working a job: from SETUP to the end",
    th: "ทำงาน: ตั้งแต่ SETUP จนจบ",
    hi: "जॉब पर काम: SETUP से अंत तक",
  },
  lead: {
    he: "באמצע המסך פרטי העבודה, בצד המכונה והמצב, ולמטה הפעולות. ההרגל הכי חשוב: קוראים הוראות לפני שמתחילים.",
    en: "The job details are in the middle, the machine and status on the side, the actions below. The most important habit: read the instructions before you start.",
    th: "รายละเอียดงานอยู่ตรงกลาง เครื่องและสถานะอยู่ด้านข้าง ปุ่มทำงานอยู่ด้านล่าง นิสัยที่สำคัญที่สุด: อ่านคำสั่งก่อนเริ่ม",
    hi: "बीच में जॉब का विवरण, किनारे पर मशीन और स्थिति, नीचे कार्रवाइयाँ। सबसे ज़रूरी आदत: शुरू करने से पहले निर्देश पढ़ें।",
  },
  steps: [
    {
      he: "לוחצים [[st.jobInstr]] וקוראים מה כתוב לתחנה שלך.",
      en: "Press [[st.jobInstr]] and read what is written for your station.",
      th: "กด [[st.jobInstr]] แล้วอ่านคำสั่งสำหรับสถานีของคุณ",
      hi: "[[st.jobInstr]] दबाएँ और अपने स्टेशन के लिए लिखा पढ़ें।",
    },
    {
      he: "מכינים את המכונה: SETUP. כשמתחילים לייצר: [[st.startRun]]. הזמן נמדד מהלחיצות האלה.",
      en: "Prepare the machine: SETUP. When production starts: [[st.startRun]]. Time is measured from these presses.",
      th: "เตรียมเครื่อง: SETUP เมื่อเริ่มผลิต: [[st.startRun]] เวลาถูกวัดจากการกดเหล่านี้",
      hi: "मशीन तैयार करें: SETUP। उत्पादन शुरू होने पर: [[st.startRun]]। समय इन्हीं दबावों से मापा जाता है।",
    },
    {
      he: "כל משטח שיוצא מהמכונה: [[st.newPallet]] (ראו את הפרק הבא). פסולת: [[st.scrap]].",
      en: "Every pallet that leaves the machine: [[st.newPallet]] (see the next chapter). Waste: [[st.scrap]].",
      th: "ทุกพาเลทที่ออกจากเครื่อง: [[st.newPallet]] (ดูบทถัดไป) ของเสีย: [[st.scrap]]",
      hi: "मशीन से निकलने वाला हर पैलेट: [[st.newPallet]] (अगला अध्याय देखें)। कचरा: [[st.scrap]]।",
    },
    {
      he: "בסוף: מה שנשאר ממשיך עם [[st.advance]] (או [[st.toStore]] בתחנה האחרונה), ואז [[st.release]].",
      en: "At the end: what is left moves on with [[st.advance]] (or [[st.toStore]] at the last station), then [[st.release]].",
      th: "ตอนจบ: ที่เหลือส่งต่อด้วย [[st.advance]] (หรือ [[st.toStore]] ที่สถานีสุดท้าย) แล้วกด [[st.release]]",
      hi: "अंत में: बचा हुआ [[st.advance]] से आगे जाता है (आख़िरी स्टेशन पर [[st.toStore]]), फिर [[st.release]]।",
    },
  ],
  rules: [
    {
      he: "באריזה אין SETUP: מדווחים ישר משטח, מדבקות ופחת.",
      en: "Packing has no SETUP: report pallets, labels and waste directly.",
      th: "งานแพ็คไม่มี SETUP: รายงานพาเลท ฉลาก และของเสียได้เลย",
      hi: "पैकिंग में SETUP नहीं होता: पैलेट, लेबल और कचरा सीधे दर्ज करें।",
    },
    {
      he: "[[st.scrap]]: הכמות שנפסלה, ובשדה [[st.scrapFrom]] מאיזה שלב הפגם הגיע (למשל הדפסה שנמרחה ונפסלה בשטאנץ).",
      en: "[[st.scrap]]: the rejected quantity, and in [[st.scrapFrom]] which stage the defect came from (e.g. smeared print found at die-cutting).",
      th: "[[st.scrap]]: จำนวนที่เสีย และในช่อง [[st.scrapFrom]] ว่าข้อบกพร่องมาจากขั้นตอนไหน (เช่น พิมพ์เลอะที่พบตอนไดคัท)",
      hi: "[[st.scrap]]: ख़राब मात्रा, और [[st.scrapFrom]] में किस चरण से दोष आया (जैसे डाई-कटिंग में मिली धुंधली छपाई)।",
    },
  ],
};

const pallet = {
  id: "pallet",
  img: "pallet",
  title: {
    he: "משטח, שלט ומדבקות",
    en: "Pallet, sign and labels",
    th: "พาเลท ป้าย และฉลาก",
    hi: "पैलेट, साइन और लेबल",
  },
  lead: {
    he: "כל משטח מקבל שלט עם ברקוד. השלט הוא מה שהתחנה הבאה סורקת, ולכן משטח בלי שלט לא קיים במערכת.",
    en: "Every pallet gets a sign with a barcode. The sign is what the next station scans, so a pallet without a sign does not exist in the system.",
    th: "ทุกพาเลทได้รับป้ายที่มีบาร์โค้ด สถานีถัดไปจะสแกนป้ายนี้ พาเลทที่ไม่มีป้ายจึงไม่มีอยู่ในระบบ",
    hi: "हर पैलेट को बारकोड वाला साइन मिलता है। अगला स्टेशन यही साइन स्कैन करता है, इसलिए बिना साइन का पैलेट सिस्टम में मौजूद नहीं।",
  },
  steps: [
    {
      he: "[[st.newPallet]] → כותבים את הכמות שעל המשטח, [[st.copies]], ולוחצים [[st.printLogo]] או [[st.printNoLogo]].",
      en: "[[st.newPallet]] → enter the quantity on the pallet and [[st.copies]], then press [[st.printLogo]] or [[st.printNoLogo]].",
      th: "[[st.newPallet]] → ใส่จำนวนบนพาเลทและ [[st.copies]] แล้วกด [[st.printLogo]] หรือ [[st.printNoLogo]]",
      hi: "[[st.newPallet]] → पैलेट की मात्रा और [[st.copies]] लिखें, फिर [[st.printLogo]] या [[st.printNoLogo]] दबाएँ।",
    },
    {
      he: "השלט יוצא במדפסת של התחנה. מדביקים אותו על המשטח, בצד שרואים.",
      en: "The sign comes out of the station printer. Stick it on the pallet, on the visible side.",
      th: "ป้ายจะออกจากเครื่องพิมพ์ของสถานี ติดบนพาเลทด้านที่มองเห็น",
      hi: "साइन स्टेशन के प्रिंटर से निकलता है। उसे पैलेट पर दिखने वाली तरफ़ चिपकाएँ।",
    },
    {
      he: "בתחנות הסופיות: [[st.boxLabel]] → [[st.totalQty]] ו[[st.perBox]] → מדבקה ממוספרת לכל קרטון.",
      en: "At the final stations: [[st.boxLabel]] → [[st.totalQty]] and [[st.perBox]] → a numbered label for every carton.",
      th: "ที่สถานีสุดท้าย: [[st.boxLabel]] → [[st.totalQty]] และ [[st.perBox]] → ฉลากมีเลขลำดับสำหรับทุกกล่อง",
      hi: "आख़िरी स्टेशनों पर: [[st.boxLabel]] → [[st.totalQty]] और [[st.perBox]] → हर कार्टन के लिए क्रमांकित लेबल।",
    },
  ],
  rules: [
    {
      he: "השלט לא יצא? [[st.restoreSign]]. המדפסת עדיין לא מדפיסה? קוראים למנהל.",
      en: "The sign didn't print? [[st.restoreSign]]. The printer still doesn't print? Call the manager.",
      th: "ป้ายไม่ออก? [[st.restoreSign]] เครื่องพิมพ์ยังไม่พิมพ์? เรียกผู้จัดการ",
      hi: "साइन नहीं छपा? [[st.restoreSign]]। प्रिंटर अब भी नहीं छाप रहा? मैनेजर को बुलाएँ।",
    },
    {
      he: "שני משטחים של אותה פקע בתחנה: [[st.mergePallet]]. משטח של פקע אחרת הונח על אותו משטח: [[st.samePallet]].",
      en: "Two pallets of the same job at the station: [[st.mergePallet]]. A pallet of another job placed on the same pallet: [[st.samePallet]].",
      th: "สองพาเลทของงานเดียวกันที่สถานี: [[st.mergePallet]] พาเลทของงานอื่นวางบนพาเลทเดียวกัน: [[st.samePallet]]",
      hi: "स्टेशन पर एक ही जॉब के दो पैलेट: [[st.mergePallet]]। दूसरे जॉब का माल उसी पैलेट पर रखा: [[st.samePallet]]।",
    },
    {
      he: "דיווח מעל 10% מהכמות שנפתחה: המסך שואל ([[st.overTitle]]). סופרים שוב לפני [[st.overYes]].",
      en: "Reporting more than 10% above the opened quantity: the screen asks ([[st.overTitle]]). Count again before [[st.overYes]].",
      th: "รายงานเกิน 10% ของจำนวนที่เปิดงาน: หน้าจอจะถาม ([[st.overTitle]]) นับใหม่อีกครั้งก่อนกด [[st.overYes]]",
      hi: "खुली मात्रा से 10% से ज़्यादा दर्ज करने पर स्क्रीन पूछती है ([[st.overTitle]])। [[st.overYes]] से पहले दोबारा गिनें।",
    },
    {
      he: "יצא יותר ממה שהגיע לתחנה? רק מנהל מוסיף כמות בתחנה. קוראים לו.",
      en: "More came out than arrived at the station? Only a manager adds quantity at a station. Call one.",
      th: "ได้ของออกมามากกว่าที่เข้ามาที่สถานี? มีแค่ผู้จัดการที่เพิ่มจำนวนที่สถานีได้ เรียกผู้จัดการ",
      hi: "स्टेशन पर आए माल से ज़्यादा निकला? स्टेशन पर मात्रा केवल मैनेजर जोड़ता है। उसे बुलाएँ।",
    },
  ],
};

const breaks = {
  id: "breaks",
  img: "break",
  title: {
    he: "הפסקת צהריים וסוף יום",
    en: "Lunch break and end of day",
    th: "พักกลางวันและเลิกงาน",
    hi: "दोपहर का ब्रेक और दिन का अंत",
  },
  lead: {
    he: "בשעת הצהריים וב־17:00 המסך שואל אם לשחרר את המכונה, כדי שזמן העבודה יהיה נכון.",
    en: "At lunch time and at 17:00 the screen asks whether to release the machine, so the work time stays correct.",
    th: "ช่วงพักกลางวันและเวลา 17:00 หน้าจอจะถามว่าจะปล่อยเครื่องไหม เพื่อให้เวลาทำงานถูกต้อง",
    hi: "दोपहर के समय और 17:00 बजे स्क्रीन पूछती है कि मशीन छोड़ें या नहीं, ताकि काम का समय सही रहे।",
  },
  steps: [
    {
      he: "יוצאים להפסקה: [[br.lunchGo]]. עובדים בהפסקה: [[br.lunchStay]].",
      en: "Going on break: [[br.lunchGo]]. Working through the break: [[br.lunchStay]].",
      th: "ไปพัก: [[br.lunchGo]] ทำงานต่อช่วงพัก: [[br.lunchStay]]",
      hi: "ब्रेक पर जा रहे हैं: [[br.lunchGo]]। ब्रेक में काम जारी: [[br.lunchStay]]।",
    },
    {
      he: "ב־17:00: הולכים הביתה [[br.eodGo]]; שעות נוספות [[br.eodStay]] (שואל שוב אחרי שעה).",
      en: "At 17:00: going home [[br.eodGo]]; overtime [[br.eodStay]] (asks again an hour later).",
      th: "เวลา 17:00: กลับบ้าน [[br.eodGo]] ทำโอที [[br.eodStay]] (จะถามอีกครั้งหลังหนึ่งชั่วโมง)",
      hi: "17:00 बजे: घर जा रहे हैं [[br.eodGo]]; ओवरटाइम [[br.eodStay]] (एक घंटे बाद फिर पूछेगा)।",
    },
    {
      he: "חוזרים לעבודה: SETUP או [[st.startRun]] מחדש.",
      en: "Back at work: SETUP or [[st.startRun]] again.",
      th: "กลับมาทำงาน: SETUP หรือ [[st.startRun]] ใหม่อีกครั้ง",
      hi: "काम पर लौटकर: फिर से SETUP या [[st.startRun]]।",
    },
  ],
  rules: [
    {
      he: "בלי תשובה תוך 15 דקות המכונה משתחררת לבד, וזמן העבודה נרשם עד שעת השאלה.",
      en: "With no answer within 15 minutes the machine is released by itself, and work time is recorded up to the time of the question.",
      th: "ถ้าไม่ตอบภายใน 15 นาที เครื่องจะถูกปล่อยเอง และเวลาทำงานจะบันทึกถึงเวลาที่ถาม",
      hi: "15 मिनट में जवाब न मिले तो मशीन अपने आप छूट जाती है, और काम का समय सवाल के समय तक दर्ज होता है।",
    },
  ],
};

const material = {
  id: "material",
  img: "material",
  title: {
    he: "בקשת חומר לתחנה",
    en: "Requesting material for the station",
    th: "ขอวัสดุสำหรับสถานี",
    hi: "स्टेशन के लिए सामग्री माँगना",
  },
  lead: {
    he: "חסר חומר עזר (להבים, דבק, סרט)? מבקשים מהמסך, והבקשה מגיעה ישר למשרד.",
    en: "Missing a supply (blades, glue, tape)? Request it from the screen and it goes straight to the office.",
    th: "ขาดวัสดุ (ใบมีด กาว เทป)? ขอจากหน้าจอ คำขอจะไปที่สำนักงานโดยตรง",
    hi: "सहायक सामग्री कम है (ब्लेड, गोंद, टेप)? स्क्रीन से माँगें, अनुरोध सीधे ऑफ़िस जाता है।",
  },
  steps: [
    {
      he: "בתור של התחנה לוחצים [[mat.button]].",
      en: "In the station queue press [[mat.button]].",
      th: "ในหน้าคิวของสถานีกด [[mat.button]]",
      hi: "स्टेशन की कतार में [[mat.button]] दबाएँ।",
    },
    {
      he: "בוחרים חומר מהרשימה של התחנה, משנים כמות ולוחצים [[mat.send]].",
      en: "Pick a material from the station's list, set the quantity and press [[mat.send]].",
      th: "เลือกวัสดุจากรายการของสถานี กำหนดจำนวนแล้วกด [[mat.send]]",
      hi: "स्टेशन की सूची से सामग्री चुनें, मात्रा बदलें और [[mat.send]] दबाएँ।",
    },
    {
      he: "חומר חדש: כותבים שם ומצלמים אותו ([[mat.camera]]). הצילום נשמר, ובפעם הבאה לא צריך לצלם שוב.",
      en: "A new material: type its name and photograph it ([[mat.camera]]). The photo is kept, so next time you don't need to photograph it again.",
      th: "วัสดุใหม่: พิมพ์ชื่อแล้วถ่ายรูป ([[mat.camera]]) รูปจะถูกเก็บไว้ ครั้งหน้าไม่ต้องถ่ายใหม่",
      hi: "नई सामग्री: नाम लिखें और फ़ोटो लें ([[mat.camera]])। फ़ोटो सहेजी जाती है, अगली बार दोबारा नहीं लेनी पड़ती।",
    },
    {
      he: "ב[[mat.myRequests]] רואים מה הוזמן, מתי יגיע ומה כבר הגיע.",
      en: "In [[mat.myRequests]] you see what was ordered, when it is due and what already arrived.",
      th: "ใน [[mat.myRequests]] จะเห็นว่าสั่งอะไรไปแล้ว จะมาถึงเมื่อไร และอะไรมาถึงแล้ว",
      hi: "[[mat.myRequests]] में दिखता है कि क्या ऑर्डर हुआ, कब आएगा और क्या आ चुका।",
    },
  ],
};

const meals = {
  id: "meals",
  img: "meal",
  title: {
    he: "הזמנת ארוחת צהריים",
    en: "Ordering lunch",
    th: "สั่งอาหารกลางวัน",
    hi: "दोपहर का खाना ऑर्डर करना",
  },
  lead: {
    he: "במפעל שמזמין ארוחות: בראש מסכי התחנה מופיעה השורה [[meal.ask]] עד שעת הסגירה.",
    en: "In a plant that orders lunch: the [[meal.ask]] bar shows at the top of the station screens until the closing time.",
    th: "ในโรงงานที่สั่งอาหาร: แถบ [[meal.ask]] จะแสดงด้านบนของหน้าจอสถานีจนถึงเวลาปิดสั่ง",
    hi: "जिस प्लांट में खाना ऑर्डर होता है: स्टेशन स्क्रीन के ऊपर [[meal.ask]] पट्टी बंद होने के समय तक दिखती है।",
  },
  steps: [
    {
      he: "לוחצים על השורה, בוחרים מהתפריט של היום ולוחצים [[meal.save]].",
      en: "Press the bar, choose from today's menu and press [[meal.save]].",
      th: "กดที่แถบ เลือกจากเมนูวันนี้แล้วกด [[meal.save]]",
      hi: "पट्टी दबाएँ, आज के मेन्यू से चुनें और [[meal.save]] दबाएँ।",
    },
    {
      he: "אפשר לשנות עד שעת הסגירה. לא אוכלים היום? [[meal.skipToday]].",
      en: "You can change it until the closing time. Not eating today? [[meal.skipToday]].",
      th: "แก้ไขได้จนถึงเวลาปิดสั่ง วันนี้ไม่กิน? [[meal.skipToday]]",
      hi: "बंद होने के समय तक बदल सकते हैं। आज नहीं खाना? [[meal.skipToday]]।",
    },
  ],
};

const qr = {
  id: "qr",
  title: {
    he: "מה מראה סריקת ה־QR",
    en: "What the QR scan shows",
    th: "การสแกน QR แสดงอะไร",
    hi: "QR स्कैन क्या दिखाता है",
  },
  lead: {
    he: "על השלט ועל מדבקת הקרטון יש QR. סריקה במצלמת הטלפון פותחת את המסלול של הפקע: איפה היא עברה, מתי וכמה.",
    en: "The sign and the carton label carry a QR. Scanning it with the phone camera opens the job's route: where it went, when and how many.",
    th: "บนป้ายและฉลากกล่องมี QR การสแกนด้วยกล้องโทรศัพท์จะเปิดเส้นทางของงาน: ผ่านที่ไหน เมื่อไร และจำนวนเท่าไร",
    hi: "साइन और कार्टन लेबल पर QR होता है। फ़ोन कैमरे से स्कैन करने पर जॉब का रास्ता खुलता है: कहाँ गया, कब और कितना।",
  },
};

// ─── מחסן ומשלוחים ───────────────────────────────────────────────────────────

const scan = {
  id: "scan",
  img: "ship-scan",
  title: {
    he: "סריקת משטחים לתעודת משלוח",
    en: "Scanning pallets onto a delivery note",
    th: "สแกนพาเลทเข้าใบส่งของ",
    hi: "डिलीवरी नोट के लिए पैलेट स्कैन",
  },
  lead: {
    he: "משטח יוצא מהמפעל רק בסריקה. כל הזמנה נפתחת בטיוטה משלה, ובסוף מאשרים ומפיקים את התעודה.",
    en: "A pallet leaves the plant only by scanning. Every order opens its own draft, and at the end you confirm and issue the note.",
    th: "พาเลทออกจากโรงงานได้ด้วยการสแกนเท่านั้น ทุกออเดอร์เปิดฉบับร่างของตัวเอง สุดท้ายยืนยันและออกใบส่งของ",
    hi: "पैलेट प्लांट से केवल स्कैन से निकलता है। हर ऑर्डर का अपना ड्राफ़्ट खुलता है, और अंत में पुष्टि करके नोट जारी करते हैं।",
  },
  steps: [
    {
      he: "פותחים [[ss.title]] ולוחצים [[ss.openCamera]]. סורקים את הברקוד שעל השלט, או מקלידים את המספר שמתחתיו.",
      en: "Open [[ss.title]] and press [[ss.openCamera]]. Scan the barcode on the sign, or type the number under it.",
      th: "เปิด [[ss.title]] แล้วกด [[ss.openCamera]] สแกนบาร์โค้ดบนป้าย หรือพิมพ์ตัวเลขใต้บาร์โค้ด",
      hi: "[[ss.title]] खोलें और [[ss.openCamera]] दबाएँ। साइन का बारकोड स्कैन करें, या उसके नीचे का नंबर लिखें।",
    },
    {
      he: "משטח ראשון פותח טיוטה להזמנה שלו. ממשיכים לסרוק את כל המשטחים שעולים למשאית.",
      en: "The first pallet opens a draft for its order. Keep scanning every pallet that goes on the truck.",
      th: "พาเลทแรกเปิดฉบับร่างสำหรับออเดอร์ของมัน สแกนต่อทุกพาเลทที่ขึ้นรถ",
      hi: "पहला पैलेट अपने ऑर्डर का ड्राफ़्ट खोलता है। ट्रक पर जाने वाले हर पैलेट को स्कैन करते रहें।",
    },
    {
      he: "משטח ליעד אחר? המסך שואל: [[ss.dontMix]] או [[ss.addSame]].",
      en: "A pallet for another destination? The screen asks: [[ss.dontMix]] or [[ss.addSame]].",
      th: "พาเลทไปปลายทางอื่น? หน้าจอจะถาม: [[ss.dontMix]] หรือ [[ss.addSame]]",
      hi: "दूसरे गंतव्य का पैलेट? स्क्रीन पूछती है: [[ss.dontMix]] या [[ss.addSame]]।",
    },
    {
      he: "בודקים את הטיוטה ולוחצים [[ss.confirm]]. התעודה יוצאת במדפסת המשרד.",
      en: "Check the draft and press [[ss.confirm]]. The note prints at the office printer.",
      th: "ตรวจฉบับร่างแล้วกด [[ss.confirm]] ใบส่งของจะพิมพ์ที่เครื่องพิมพ์สำนักงาน",
      hi: "ड्राफ़्ट जाँचें और [[ss.confirm]] दबाएँ। नोट ऑफ़िस प्रिंटर पर छपता है।",
    },
  ],
  rules: [
    {
      he: "המסך מזהיר כשיש במחסן משטח ישן יותר של אותו מוצר: שולחים קודם את הישן.",
      en: "The screen warns when an older pallet of the same product is in the warehouse: ship the older one first.",
      th: "หน้าจอจะเตือนเมื่อมีพาเลทเก่ากว่าของสินค้าเดียวกันในคลัง: ส่งพาเลทเก่าก่อน",
      hi: "गोदाम में उसी उत्पाद का पुराना पैलेट हो तो स्क्रीन चेतावनी देती है: पहले पुराना भेजें।",
    },
    {
      he: "שני שלטים על משטח פיזי אחד: [[ss.samePallet]]. בתעודה הם נספרים כמשטח אחד.",
      en: "Two signs on one physical pallet: [[ss.samePallet]]. On the note they count as one pallet.",
      th: "สองป้ายบนพาเลทจริงเดียวกัน: [[ss.samePallet]] ในใบส่งของจะนับเป็นพาเลทเดียว",
      hi: "एक भौतिक पैलेट पर दो साइन: [[ss.samePallet]]। नोट में वे एक पैलेट गिने जाते हैं।",
    },
    {
      he: "טעות בטיוטה? [[ss.cancelDraft]]: כל המשטחים חוזרים לממתין למשלוח וסורקים מחדש.",
      en: "A mistake in the draft? [[ss.cancelDraft]]: all its pallets go back to waiting for shipment and you scan again.",
      th: "ฉบับร่างผิด? [[ss.cancelDraft]]: ทุกพาเลทกลับไปรอส่ง แล้วสแกนใหม่",
      hi: "ड्राफ़्ट में ग़लती? [[ss.cancelDraft]]: सारे पैलेट शिपमेंट की प्रतीक्षा में लौटते हैं और फिर से स्कैन करें।",
    },
  ],
};

const cartons = {
  id: "cartons",
  title: {
    he: "משלוח בקרטונים ולא במשטחים",
    en: "Shipping cartons, not pallets",
    th: "ส่งเป็นกล่อง ไม่ใช่พาเลท",
    hi: "पैलेट नहीं, कार्टन भेजना",
  },
  lead: {
    he: "לקוח שמקבל קרטונים בודדים: בלשונית [[ss.tabCartons]] סורקים את ה־QR שעל מדבקת כל קרטון. הקרטונים יורדים מהמשטח שלהם.",
    en: "A customer who gets single cartons: in the [[ss.tabCartons]] tab scan the QR on each carton's label. The cartons are taken off their pallet.",
    th: "ลูกค้าที่รับเป็นกล่อง: ในแท็บ [[ss.tabCartons]] สแกน QR บนฉลากของแต่ละกล่อง กล่องจะถูกหักออกจากพาเลทของมัน",
    hi: "जिस ग्राहक को अलग कार्टन जाते हैं: [[ss.tabCartons]] टैब में हर कार्टन के लेबल का QR स्कैन करें। कार्टन अपने पैलेट से घटते हैं।",
  },
};

const sign = {
  id: "sign",
  title: {
    he: "חתימה על תעודות בטלפון",
    en: "Signing notes on the phone",
    th: "เซ็นใบส่งของบนโทรศัพท์",
    hi: "फ़ोन पर नोट पर हस्ताक्षर",
  },
  lead: {
    he: "לקוח שאוסף בעצמו או נהג חיצוני: בלשונית [[ss.tabSign]] בוחרים את התעודות שלו, והוא חותם באצבע על המסך. אפשר כמה תעודות בחתימה אחת.",
    en: "A customer who collects or an outside driver: in the [[ss.tabSign]] tab pick their notes and they sign with a finger on the screen. Several notes can take one signature.",
    th: "ลูกค้ามารับเองหรือคนขับภายนอก: ในแท็บ [[ss.tabSign]] เลือกใบส่งของของเขา แล้วเขาเซ็นด้วยนิ้วบนหน้าจอ หลายใบใช้ลายเซ็นเดียวได้",
    hi: "ख़ुद लेने आया ग्राहक या बाहरी ड्राइवर: [[ss.tabSign]] टैब में उसके नोट चुनें, वह स्क्रीन पर उँगली से हस्ताक्षर करता है। कई नोट एक हस्ताक्षर से हो सकते हैं।",
  },
};

const load = {
  id: "load",
  img: "warehouse",
  title: {
    he: "העמסה למשאית",
    en: "Loading the truck",
    th: "ขึ้นของบนรถ",
    hi: "ट्रक लोड करना",
  },
  lead: {
    he: "[[mw.title]] מראה כל משאית של היום, מה מתוכנן לעלות ומה כבר נסרק.",
    en: "[[mw.title]] shows every truck of the day, what is planned to load and what was already scanned.",
    th: "[[mw.title]] แสดงรถทุกคันของวันนี้ สิ่งที่วางแผนขึ้นรถ และที่สแกนแล้ว",
    hi: "[[mw.title]] में आज का हर ट्रक, क्या लोड होना है और क्या स्कैन हो चुका, दिखता है।",
  },
  steps: [
    {
      he: "בוחרים משאית ([[mw.pickTruck]]) וסורקים כל משטח שעולה.",
      en: "Pick a truck ([[mw.pickTruck]]) and scan each pallet that goes up.",
      th: "เลือกรถ ([[mw.pickTruck]]) แล้วสแกนทุกพาเลทที่ขึ้นรถ",
      hi: "ट्रक चुनें ([[mw.pickTruck]]) और चढ़ने वाला हर पैलेट स्कैन करें।",
    },
    {
      he: "מעמיסים בסדר הפוך לפריקה: מה שנמסר אחרון עולה ראשון.",
      en: "Load in reverse delivery order: what is delivered last goes on first.",
      th: "ขึ้นของกลับลำดับการส่ง: ของที่ส่งสุดท้ายขึ้นก่อน",
      hi: "डिलीवरी के उल्टे क्रम में लोड करें: जो आख़िर में उतरेगा वह पहले चढ़ेगा।",
    },
    {
      he: "המסך מראה מה חסר ומה עלה מעבר לתכנון. משטח שלא בסידור שואל אם להעלות בכל זאת.",
      en: "The screen shows what is missing and what went up beyond the plan. A pallet not in the plan asks whether to load it anyway.",
      th: "หน้าจอแสดงสิ่งที่ขาดและสิ่งที่ขึ้นเกินแผน พาเลทที่ไม่อยู่ในแผนจะถามว่าจะขึ้นรถไหม",
      hi: "स्क्रीन दिखाती है क्या कम है और क्या योजना से ज़्यादा चढ़ा। योजना से बाहर का पैलेट पूछता है कि फिर भी लोड करें या नहीं।",
    },
  ],
  rules: [
    {
      he: "אין קליטה במחסן? הסריקות נשמרות בטלפון ([[mw.tileQueue]]) ונשלחות לבד כשחוזרת הקליטה.",
      en: "No signal in the warehouse? Scans are kept on the phone ([[mw.tileQueue]]) and sent by themselves when the signal is back.",
      th: "ไม่มีสัญญาณในคลัง? การสแกนจะเก็บในโทรศัพท์ ([[mw.tileQueue]]) และส่งเองเมื่อมีสัญญาณ",
      hi: "गोदाम में सिग्नल नहीं? स्कैन फ़ोन में रहते हैं ([[mw.tileQueue]]) और सिग्नल लौटने पर अपने आप भेजे जाते हैं।",
    },
  ],
};

const receive = {
  id: "receive",
  img: "receive",
  title: {
    he: "קבלת סחורה מספקים",
    en: "Receiving goods from suppliers",
    th: "รับสินค้าจากซัพพลายเออร์",
    hi: "सप्लायर से माल प्राप्त करना",
  },
  lead: {
    he: "סחורה שהגיעה נקלטת מול הזמנת הרכש, בלי מחירים. מי שסומן מחסנאי רואה את המסך [[rcv.title]].",
    en: "Goods that arrived are received against the purchase order, with no prices. Whoever is marked storekeeper sees the [[rcv.title]] screen.",
    th: "สินค้าที่มาถึงจะรับเทียบกับใบสั่งซื้อ โดยไม่มีราคา ผู้ที่ถูกกำหนดเป็นคนดูแลคลังจะเห็นหน้าจอ [[rcv.title]]",
    hi: "आया माल ख़रीद ऑर्डर से मिलाकर लिया जाता है, बिना क़ीमतों के। जिसे स्टोरकीपर चिह्नित किया गया है वह [[rcv.title]] स्क्रीन देखता है।",
  },
  steps: [
    {
      he: "מחפשים את ההזמנה לפי ספק, מספר הזמנה או מק״ט.",
      en: "Find the order by supplier, order number or item code.",
      th: "ค้นหาใบสั่งด้วยชื่อซัพพลายเออร์ เลขใบสั่ง หรือรหัสสินค้า",
      hi: "सप्लायर, ऑर्डर नंबर या आइटम कोड से ऑर्डर खोजें।",
    },
    {
      he: "בכל שורה כותבים כמה [[rcv.arrived]] בפועל (סופרים, לא מעתיקים מהתעודה).",
      en: "On each line enter how much actually [[rcv.arrived]] (count it, don't copy from the note).",
      th: "ในแต่ละบรรทัดใส่จำนวนที่ [[rcv.arrived]] จริง (นับเอง อย่าคัดลอกจากใบส่งของ)",
      hi: "हर पंक्ति में लिखें कि असल में कितना [[rcv.arrived]] (गिनें, नोट से नक़ल न करें)।",
    },
    {
      he: "[[rcv.photoTake]], כותבים את מספר התעודה ולוחצים [[rcv.confirm]].",
      en: "[[rcv.photoTake]], type the note number and press [[rcv.confirm]].",
      th: "[[rcv.photoTake]] พิมพ์เลขใบส่งของแล้วกด [[rcv.confirm]]",
      hi: "[[rcv.photoTake]], नोट नंबर लिखें और [[rcv.confirm]] दबाएँ।",
    },
  ],
  rules: [
    {
      he: "הגיע פחות מההזמנה? הקבלה נשמרת כמו שהיא, והאדמיניסטרציה מקבלת התראה.",
      en: "Less arrived than ordered? The receipt is saved as it is and the office gets an alert.",
      th: "ได้รับน้อยกว่าที่สั่ง? การรับจะบันทึกตามจริง และสำนักงานจะได้รับการแจ้งเตือน",
      hi: "ऑर्डर से कम आया? रसीद जैसी है वैसी सहेजी जाती है और ऑफ़िस को सूचना जाती है।",
    },
  ],
};

// ─── נהג (אפליקציית הנהג — המסכים שלה בעברית) ─────────────────────────────

const HE_EN = ["he", "en"];

const driverStart = {
  id: "start",
  title: { he: "האפליקציה והחיבור", en: "The app and pairing" },
  lead: {
    he: "האפליקציה של הנהג מותקנת בטלפון של המשאית, והמשרד מצמיד אותה פעם אחת. אין שם משתמש וסיסמה.",
    en: "The driver app is installed on the truck's phone and the office pairs it once. There is no user name or password.",
  },
  steps: [
    {
      he: "כשיש גרסה חדשה מופיע «גרסה חדשה מוכנה». לוחצים כשעומדים, לא בנסיעה.",
      en: "When a new version is ready, «גרסה חדשה מוכנה» (new version ready) appears. Press it while parked, not while driving.",
    },
    {
      he: "המיקום משותף עם הסדרן רק בזמן מסלול, כדי שהמשרד והלקוחות יידעו מתי מגיעים.",
      en: "Your location is shared with the dispatcher only during a route, so the office and customers know when you arrive.",
    },
  ],
};

const driverDay = {
  id: "day",
  title: { he: "הסידור של היום", en: "Today's route" },
  lead: {
    he: "התחנות מופיעות אחרי שהמשרד אישר סידור. עד אז כתוב «אין היום סידור מאושר».",
    en: "Stops appear after the office approves a route. Until then it says «אין היום סידור מאושר» (no approved route today).",
  },
  steps: [
    {
      he: "«התחנה הבאה» למעלה: כתובת, שעה משוערת והערות מיוחדות. קוראים את ההערות לפני היציאה.",
      en: "«התחנה הבאה» (next stop) at the top: address, estimated time and special notes. Read the notes before you leave.",
    },
    {
      he: "«ניווט ב־Waze» פותח ניווט, «התקשר» מתקשר לאיש הקשר.",
      en: "«ניווט ב־Waze» opens navigation, «התקשר» calls the contact.",
    },
    {
      he: "נתקעת או שינית דרך? «חשב מחדש מהמיקום שלי» מעדכן את השעות.",
      en: "Stuck or changed route? «חשב מחדש מהמיקום שלי» (recalculate from my location) updates the times.",
    },
    {
      he: "«הסידור של מחר» מראה מה מתוכנן למחר, כשהמשרד כבר אישר.",
      en: "«הסידור של מחר» shows tomorrow's plan once the office approved it.",
    },
  ],
};

const driverLoad = {
  id: "load",
  title: { he: "טעינה ותעודות", en: "Loading and notes" },
  lead: {
    he: "ב«טעינה ותעודות» רואים מה עולה למשאית ואילו תעודות נבנות. תעודה יוצאת רק אחרי אישור המשרד.",
    en: "In «טעינה ותעודות» (loading and notes) you see what goes on the truck and which notes are being built. A note leaves only after the office approves it.",
  },
};

const driverDeliver = {
  id: "deliver",
  title: {
    he: "מסירה וחתימת הלקוח",
    en: "Delivery and the customer's signature",
  },
  lead: {
    he: "בכל לקוח: מגיעים, מורידים, והלקוח חותם על המסך.",
    en: "At every customer: arrive, unload, and the customer signs on the screen.",
  },
  steps: [
    {
      he: "לוחצים «הגעתי, לחתימה». הלקוח חותם באצבע על המסך.",
      en: "Press «הגעתי, לחתימה» (arrived, to signature). The customer signs with a finger on the screen.",
    },
    {
      he: "לא הכל ירד? «מסירה חלקית». לא נמסר בכלל? «בעיה במסירה» עם הסיבה.",
      en: "Not everything unloaded? «מסירה חלקית» (partial delivery). Not delivered at all? «בעיה במסירה» (delivery problem) with the reason.",
    },
    {
      he: "הלקוח לא שם? «דילוג על התחנה, לחזור אליה בסוף».",
      en: "Customer not there? «דילוג על התחנה, לחזור אליה בסוף» (skip the stop, come back at the end).",
    },
  ],
  rules: [
    {
      he: "אין קליטה? ממשיכים לעבוד. החתימות נשמרות בטלפון («חתימות ממתינות לקליטה») ונשלחות כשחוזרת הקליטה.",
      en: "No signal? Keep working. Signatures are kept on the phone («חתימות ממתינות לקליטה», waiting for signal) and sent when the signal returns.",
    },
    {
      he: "בנסיעה החתימה, הטעינה וההגדרות נעולות. הן נפתחות כשעוצרים.",
      en: "While driving, signing, loading and settings are locked. They open when you stop.",
    },
  ],
};

// ─── ספק חיצוני ──────────────────────────────────────────────────────────────

const supStart = {
  id: "start",
  title: { he: "הכניסה שלכם", en: "Your access" },
  lead: {
    he: "המפעל פתח לכם משתמש. רואים רק את המכונות שלכם, את המשטחים שיצאו מהן ואת התעודות שלכם.",
    en: "The plant opened a user for you. You see only your machines, the pallets that left them and your own notes.",
  },
  steps: [
    {
      he: "נכנסים עם שם המשתמש והסיסמה שקיבלתם, ובוחרים את המכונה.",
      en: "Sign in with the user name and password you received and pick your machine.",
    },
  ],
};

const supStation = {
  id: "station",
  img: "station",
  title: { he: "התחנה שלכם", en: "Your station" },
  lead: {
    he: "עובדים בדיוק כמו עובד במפעל: סורקים את השלט, קוראים [[st.jobInstr]], SETUP, [[st.startRun]], ולכל משטח [[st.newPallet]] עם שלט.",
    en: "You work exactly like a plant worker: scan the sign, read [[st.jobInstr]], SETUP, [[st.startRun]], and for every pallet [[st.newPallet]] with a sign.",
  },
  rules: [
    {
      he: "השלט שאתם מדפיסים הוא מה שהמפעל סורק כשהמשטח חוזר. משטח בלי שלט לא נקלט.",
      en: "The sign you print is what the plant scans when the pallet comes back. A pallet without a sign is not received.",
    },
  ],
};

const supScan = {
  id: "scan",
  img: "ship-scan",
  title: { he: "החזרת משטחים למפעל", en: "Sending pallets back to the plant" },
  lead: {
    he: "סורקים את השלטים של המשטחים שיוצאים אליכם חזרה למפעל, ושולחים למשרד לאישור.",
    en: "Scan the signs of the pallets going back to the plant and send them to the office for approval.",
  },
  steps: [
    {
      he: "[[ss.title]] → סורקים כל שלט.",
      en: "[[ss.title]] → scan every sign.",
    },
    {
      he: "בסיום לוחצים [[ss.send]]. הטיוטה ננעלת.",
      en: "When done press [[ss.send]]. The draft is locked.",
    },
    {
      he: "כשהמשרד מאשר, מקור והעתק של התעודה יוצאים במדפסת שלכם.",
      en: "Once the office approves, the original and copy of the note print at your printer.",
    },
  ],
};

const supSign = {
  id: "sign",
  title: { he: "חתימה על התעודות שלכם", en: "Signing your notes" },
  lead: {
    he: "תעודה שהמפעל שלח אליכם נחתמת במסך החתימה שלכם, באצבע.",
    en: "A note the plant sent you is signed on your signing screen, with a finger.",
  },
};

// ─── סוכן שטח ────────────────────────────────────────────────────────────────

const HE = ["he"];

const agentPrice = {
  id: "price",
  title: { he: "תמחור מהטלפון בקישור שלך" },
  lead: {
    he: "המפעל נותן לך קישור תמחור אישי. מי שיש לו את הקישור מתמחר לעצמו, בלי כניסה לאתר.",
  },
  steps: [
    {
      he: "«צלמו את הקופסה»: צילום של הקופסה של הלקוח. המידות וסוג ההדבקה נקראים מהצילום.",
    },
    { he: "«חומר הקופסה?», צבעים ו«גימורים»: בוחרים מהאפשרויות של המחירון." },
    { he: "«כמויות»: עד כמה כמויות להשוואה. «המחיר שלכם» מופיע לכל כמות." },
    { he: "«שליחת הצעה ללקוח במייל», או שליחת בקשה להצעה למשרד." },
  ],
  rules: [
    {
      he: "המחיר = עלות לפי המחירון של המפעל ועוד המרווח של הקישור שלך. לא משנים מחיר ידנית בקישור.",
    },
  ],
};

const agentHash = {
  id: "hash",
  title: { he: "דוחות חשבשבת של הלקוחות שלך" },
  lead: {
    he: "[[home.hash]] במסך הבית: לקוחות, הזמנות, תעודות, חשבוניות וחוב, ישר מחשבשבת, רק של הלקוחות שלך (לפי מספר הסוכן).",
  },
  steps: [
    {
      he: "מחפשים לקוח, ובוחרים מה לראות. הנתונים נקראים בזמן אמת מהשרת של המפעל, ולכן לפעמים לוקח כמה שניות.",
    },
  ],
};

const agentQuote = {
  id: "quote",
  title: { he: "הצעות המחיר שלך באתר" },
  lead: {
    he: "מסך הצעת המחיר מראה את ההצעות שלך ואת אלה ששלחו אליך. הצעה שהלקוח אישר הופכת להזמנה במשרד.",
  },
};

// ─── הגדרות המדריכים ─────────────────────────────────────────────────────────

/** סדר הפרקים = סדר היום של התפקיד (הבעלים 16.12: "לפי שימוש אמיתי יומיומי") */
// ─── הקמת מפעל (שלב 3 של התוכנית, 16.12.2026): מי שפותח מפעל חדש ב־/start, עברית ואנגלית ─────────────────────

const setupBefore = {
  id: "before",
  title: { he: "לפני שמתחילים", en: "Before you start" },
  lead: {
    he: "פתיחת מפעל היא אשף של 11 שלבים, כ־30 דקות. מה שלא מוכן עכשיו אפשר לדלג ולהשלים אחר כך מההגדרות.",
    en: "Opening a plant is a wizard of 11 steps, about 30 minutes. Anything not ready now can be skipped and finished later in the settings.",
  },
  rules: [
    {
      he: "קישור ההזמנה לפתיחת המפעל (נשלח אליכם במייל) ומייל שלכם, שאליו יגיע קישור אישור.",
      en: "The invitation link to open the plant (sent to you by email) and your own email, where a confirmation link will arrive.",
    },
    {
      he: "רשימת התחנות והמכונות במפעל, בסדר הייצור.",
      en: "The list of stations and machines in the plant, in production order.",
    },
    {
      he: "מחשב Windows 10 או 11 שדולק כל הזמן, עם אינטרנט ומשתמש עם הרשאות מנהל, לשרת המקומי. מומלץ מחשב שני לגיבוי.",
      en: "A Windows 10 or 11 computer that is always on, with internet and an administrator account, for the local server. A second computer for backup is recommended.",
    },
    {
      he: "לא חובה, ואפשר אחר כך: קובץ Excel של לקוחות, פריטים ומבלטים; ח.פ., כתובת ולוגו למסמכים; המספר האחרון של הזמנות, פקעות ותעודות במערכת הקודמת.",
      en: "Optional, and possible later: an Excel file of customers, items and dies; company number, address and logo for documents; the last order, work order and delivery note numbers in the previous system.",
    },
  ],
};

const setupPlant = {
  id: "plant",
  title: {
    he: "חשבון, מפעל, תחנות ושדות",
    en: "Account, plant, stations and fields",
  },
  lead: {
    he: "ארבעת השלבים הראשונים בונים את המפעל: מי אתם, איפה, ואיזה תחנות יש.",
    en: "The first four steps build the plant: who you are, where, and which stations there are.",
  },
  steps: [
    {
      he: "[[start.step1]]: שם, מייל וסיסמה, ו[[start.signUp]]. מאשרים את המייל מהקישור שנשלח (אפשר להמשיך בשלבים בינתיים).",
      en: "[[start.step1]]: name, email and password, then [[start.signUp]]. Confirm your email from the link that was sent (you can go on with the steps meanwhile).",
    },
    {
      he: "[[start.step2]]: [[start.factoryName]], [[start.country]], [[start.lang]], [[start.currency]], [[start.timeZone]], [[start.dateFormat]] ו[[start.logo]].",
      en: "[[start.step2]]: [[start.factoryName]], [[start.country]], [[start.lang]], [[start.currency]], [[start.timeZone]], [[start.dateFormat]] and [[start.logo]].",
    },
    {
      he: "[[start.step3]]: כל התחנות שהמערכת מכירה, בסדר הייצור. מוחקים (×) מה שלא קיים, משנים שם, ו[[start.addMachine]] לכל מכונה. תחנה שנעשית אצל ספק: מסמנים [[start.outsource]] ובוחרים ספק. כל פקע נגמרת ב״ממתין למשלוח״.",
      en: "[[start.step3]]: every station the system knows, in production order. Remove (×) what you don't have, rename, and [[start.addMachine]] for each machine. A station done by a supplier: tick [[start.outsource]] and pick the supplier. Every work order ends at the waiting-for-shipping station.",
    },
    {
      he: "[[start.step4]]: מה העובד ממלא בכל תחנה (למשל צבעים בהדפסה, מבלט בשטאנץ). אפשר לדלג ולהשאיר את ברירת המחדל.",
      en: "[[start.step4]]: what the worker fills in at each station (for example colors at print, the die at die-cut). You can skip and keep the defaults.",
    },
  ],
};

const setupServer = {
  id: "server",
  title: {
    he: "השרת המקומי: GOLD FLOW Server",
    en: "The local server: GOLD FLOW Server",
  },
  lead: {
    he: "תוכנה קטנה במחשב Windows במפעל: מדפיסה ישר למדפסות, מגבה, מחברת לחשבשבת ומפעילה את שעון הנוכחות. התקנה אחת, והיא מתעדכנת לבד.",
    en: "A small program on a Windows computer in the plant: it prints straight to the printers, backs up, connects to the accounting system and runs the attendance clock. One install, and it updates itself.",
  },
  steps: [
    {
      he: "בשלב [[start.step5]] מורידים ומתקינים במחשב השרת. הפקודה להתקנה מופיעה בשלב, אותה פקודה לכל גרסת Windows (מדביקים ב־PowerShell כמנהל).",
      en: "In the [[start.step5]] step, download and install on the server computer. The install command is shown in the step, the same command for every Windows version (paste it into PowerShell as administrator).",
    },
    {
      he: "[[start.srv.code]], ומקלידים את הקוד בתוכנה שהותקנה. הקוד לשימוש אחד ותקף לזמן קצר.",
      en: "[[start.srv.code]], and type the code in the installed program. The code is single-use and valid for a short time.",
    },
    {
      he: "האשף בודק כל 20 שניות. כשמופיע ״השרת מחובר״ עם שם המחשב, ממשיכים.",
      en: "The wizard checks every 20 seconds. When it shows the server is connected, with the computer's name, continue.",
    },
  ],
  trouble: [
    [
      {
        he: "אין הרשאות מנהל במחשב",
        en: "No administrator rights on the computer",
      },
      {
        he: "שולחים את הקישור מהשלב לאיש ה־IT ([[start.srv.it.title]]). אפשר [[start.srv.later]] ולהתקין אחר כך מ[[dls.tile]].",
        en: "Send the link from the step to your IT person ([[start.srv.it.title]]). You can [[start.srv.later]] and install later from [[dls.tile]].",
      },
    ],
    [
      { he: "האנטי־וירוס חוסם", en: "The antivirus blocks it" },
      {
        he: "בודקים את הקובץ (SHA-256) כמו שמוסבר בשלב, ומאשרים אותו באנטי־וירוס.",
        en: "Check the file (SHA-256) as explained in the step, and allow it in the antivirus.",
      },
    ],
    [
      { he: "השרת לא מתחבר", en: "The server does not connect" },
      {
        he: "המחשב דולק ומחובר לאינטרנט? הקוד עוד תקף? [[start.srv.newCode]] ומקלידים שוב.",
        en: "Is the computer on and online? Is the code still valid? [[start.srv.newCode]] and type it again.",
      },
    ],
  ],
};

const setupData = {
  id: "data",
  title: {
    he: "מדפסות, ייבוא, מסמכים ומספור",
    en: "Printers, import, documents and numbering",
  },
  lead: {
    he: "ארבעה שלבים שאפשר לדלג עליהם ולהשלים אחר כך מההגדרות. כדאי לעשות אותם לפני ההזמנה הראשונה.",
    en: "Four steps you can skip and finish later in the settings. Best done before the first order.",
  },
  steps: [
    {
      he: "[[start.step6]]: המדפסות שהשרת מצא, ואיזו מדפסת מדפיסה שלטי משטח ומדבקות בכל תחנה.",
      en: "[[start.step6]]: the printers the server found, and which printer prints pallet tags and labels at each station.",
    },
    {
      he: "[[start.step7]]: לקוחות, פריטים ומבלטים מקובץ Excel או CSV. אין קובץ? [[imp.pick.template]]. מתאימים עמודות, [[imp.map.next]], ורואים מה ייכנס לפני הקליטה.",
      en: "[[start.step7]]: customers, items and dies from an Excel or CSV file. No file? [[imp.pick.template]]. Match the columns, [[imp.map.next]], and see what will go in before importing.",
    },
    {
      he: "[[start.step8]]: מה שמודפס בראש ובתחתית כל מסמך. חובה: ח.פ. וכתובת.",
      en: "[[start.step8]]: what is printed at the top and bottom of every document. Required: company number and address.",
    },
    {
      he: "[[start.step9]]: מאיזה מספר ממשיכות הזמנות, פקעות, תעודות משלוח ומק״טים. מפעל שעובר ממערכת אחרת ממשיך מהמספר שלו.",
      en: "[[start.step9]]: where orders, work orders, delivery notes and item codes continue from. A plant moving from another system continues from its own number.",
    },
  ],
  rules: [
    {
      he: "מספר שכבר הונפק לא משתנה. קובעים מספור לפני המסמך הראשון.",
      en: "A number already issued never changes. Set the numbering before the first document.",
    },
  ],
};

const setupTeam = {
  id: "team",
  title: { he: "צוות, מודולים ופתיחה", en: "Team, modules and opening" },
  lead: {
    he: "מי עובד במפעל, אילו חלקים של המערכת דולקים, ופתיחת המפעל.",
    en: "Who works in the plant, which parts of the system are on, and opening the plant.",
  },
  steps: [
    {
      he: "[[start.step10]]: אתם הבעלים. [[start.addMember]] לכל מנהל ועובד, עם תפקיד. מנהלים נכנסים במייל, עובדים בשם משתמש וקוד בן 4 ספרות.",
      en: "[[start.step10]]: you are the owner. [[start.addMember]] for each manager and worker, with a role. Managers sign in by email, workers by user name and a 4-digit code.",
    },
    {
      he: "[[start.step11]]: מדליקים את המודולים שצריך עכשיו (אפשר להדליק ולכבות בכל רגע). בודקים את הסיכום ו[[start.open]].",
      en: "[[start.step11]]: turn on the modules you need now (you can turn them on and off at any time). Check the summary and [[start.open]].",
    },
    {
      he: "אחרי הפתיחה: [[start.cards]] להדפסה ולחלוקה, ו[[start.firstJob]].",
      en: "After opening: [[start.cards]] to print and hand out, and [[start.firstJob]].",
    },
  ],
  rules: [
    {
      he: "המפעל נפתח נקי: בלי נתוני הדגמה, בלי חיבור להנהלת חשבונות ובלי הדפסות, עד שמחברים.",
      en: "The plant opens clean: no demo data, no accounting connection and no printing, until you connect them.",
    },
  ],
};

const setupAfter = {
  id: "after",
  title: { he: "השבוע הראשון", en: "The first week" },
  lead: {
    he: "מה עוד להגדיר כדי שהרצפה תעבוד לבד. ברשימה במסך הבית רואים מה נשאר.",
    en: "What else to set up so the floor runs by itself. The list on the home screen shows what is left.",
  },
  steps: [
    {
      he: "טאבלט בכל תחנה: מתקינים את אפליקציית הטאבלט מ[[dls.tile]] ומשייכים אותו לתחנה בניהול ← טאבלטים.",
      en: "A tablet at each station: install the tablet app from [[dls.tile]] and pair it with the station in Settings → Tablets.",
    },
    {
      he: "שעון נוכחות: מדליקים את מודול הנוכחות, ולכל עובד [[att.member.enroll]] בכרטיס העובד.",
      en: "Attendance clock: turn on the attendance module, and for each worker [[att.member.enroll]] on the worker card.",
    },
    {
      he: "נהגים: אפליקציית הנהג לאנדרואיד מ[[dls.tile]]; הקוד לחיבור בסידור משלוחים ← [[disp.settings]].",
      en: "Drivers: the Android driver app from [[dls.tile]]; the pairing code is in Dispatch → [[disp.settings]].",
    },
    {
      he: "הדרכה: במרכז ההדרכה לכל אחד המדריך שלו, ולכל תחנה כרטיס A4 לתלייה. מדפיסים לעובדים את המדריך בשפה שלהם.",
      en: "Training: in the training center everyone has their own guide, and each station has an A4 card to hang. Print each worker's guide in their language.",
    },
  ],
};

export const FIELD = {
  worker: {
    langs: ALL,
    name: {
      he: "מדריך עובד תחנה",
      en: "Station worker guide",
      th: "คู่มือพนักงานประจำสถานี",
      hi: "स्टेशन कर्मचारी गाइड",
    },
    hint: {
      he: "החתמה, התור, SETUP ועד המשטח, פחת, חומר, הפסקות וארוחה",
      en: "Clock-in, the queue, SETUP to pallet, waste, material, breaks and lunch",
      th: "ลงเวลา คิวงาน SETUP จนถึงพาเลท ของเสีย วัสดุ การพัก และอาหาร",
      hi: "हाज़िरी, कतार, SETUP से पैलेट तक, कचरा, सामग्री, ब्रेक और खाना",
    },
    chapters: [
      lang,
      punch,
      queue,
      station,
      pallet,
      breaks,
      material,
      meals,
      qr,
      trouble,
    ],
  },
  warehouse: {
    langs: ALL,
    name: {
      he: "מדריך מחסן ומשלוחים",
      en: "Warehouse and shipping guide",
      th: "คู่มือคลังสินค้าและการส่งของ",
      hi: "गोदाम और शिपिंग गाइड",
    },
    hint: {
      he: "סריקת משטחים לתעודה, קרטונים, חתימה, העמסה למשאית וקבלת סחורה",
      en: "Scanning pallets onto notes, cartons, signing, truck loading and receiving goods",
      th: "สแกนพาเลทเข้าใบส่งของ กล่อง การเซ็น การขึ้นรถ และการรับสินค้า",
      hi: "नोट के लिए पैलेट स्कैन, कार्टन, हस्ताक्षर, ट्रक लोडिंग और माल प्राप्ति",
    },
    chapters: [lang, punch, scan, cartons, sign, load, receive, qr, trouble],
  },
  punch: {
    langs: ALL,
    name: {
      he: "מדריך החתמת שעון",
      en: "Clocking-in guide",
      th: "คู่มือการลงเวลา",
      hi: "हाज़िरी गाइड",
    },
    hint: {
      he: "רישום הטלפון והחתמת כניסה ויציאה",
      en: "Registering your phone and clocking in and out",
      th: "ลงทะเบียนโทรศัพท์และลงเวลาเข้า-ออก",
      hi: "फ़ोन पंजीकरण और आने-जाने की हाज़िरी",
    },
    chapters: [enroll, punch, trouble],
  },
  driver: {
    langs: HE_EN,
    name: { he: "מדריך נהג", en: "Driver guide" },
    hint: {
      he: "האפליקציה, הסידור של היום, טעינה, מסירה וחתימת לקוח",
      en: "The app, today's route, loading, delivery and the customer's signature",
    },
    chapters: [driverStart, driverDay, driverLoad, driverDeliver, trouble],
  },
  supplier: {
    langs: HE_EN,
    name: { he: "מדריך ספק חיצוני", en: "Outside supplier guide" },
    hint: {
      he: "התחנה שלכם, שלטים, החזרת משטחים וחתימה על תעודות",
      en: "Your station, signs, sending pallets back and signing notes",
    },
    chapters: [supStart, supStation, supScan, supSign, trouble],
  },
  agent: {
    langs: HE,
    name: { he: "מדריך סוכן שטח" },
    hint: { he: "תמחור מהטלפון, הצעות ודוחות חשבשבת של הלקוחות שלך" },
    chapters: [agentPrice, agentQuote, agentHash, trouble],
  },
  setup: {
    langs: HE_EN,
    name: { he: "מדריך הקמת מפעל", en: "Plant setup guide" },
    hint: {
      he: "פתיחת מפעל חדש: האשף שלב אחר שלב, השרת המקומי, ייבוא, מספור, צוות והשבוע הראשון",
      en: "Opening a new plant: the wizard step by step, the local server, import, numbering, team and the first week",
    },
    chapters: [
      setupBefore,
      setupPlant,
      setupServer,
      setupData,
      setupTeam,
      setupAfter,
    ],
  },
};

/**
 * כרטיס תלייה לכל תחנה (A4 אחד, ליד המכונה): חמישה צעדים של כל עבודה, בשפת העובד. center = מזהה התחנה (catalog CENTERS).
 * extra = הצעד שמיוחד לתחנה; noSetup = תחנה בלי SETUP (אריזה): צעד ה־SETUP לא מופיע בכרטיס.
 */
export const CARDS = {
  print: {
    extra: {
      he: "לפני SETUP: הפנטונים והפורמולה ב[[st.jobInstr]]. בסוף: רושמים כמה צבע חזר.",
      en: "Before SETUP: the Pantones and formula in [[st.jobInstr]]. At the end: record how much ink came back.",
      th: "ก่อน SETUP: ดูแพนโทนและสูตรใน [[st.jobInstr]] ตอนจบ: บันทึกปริมาณหมึกที่เหลือคืน",
      hi: "SETUP से पहले: [[st.jobInstr]] में पैनटोन और फ़ॉर्मूला। अंत में: कितनी स्याही लौटी दर्ज करें।",
    },
  },
  die: {
    extra: {
      he: "לפני SETUP: בודקים שמספר המבלט על המכונה הוא המספר שבהוראות.",
      en: "Before SETUP: check that the die number on the machine is the one in the instructions.",
      th: "ก่อน SETUP: ตรวจว่าเลขแม่พิมพ์บนเครื่องตรงกับเลขในคำสั่ง",
      hi: "SETUP से पहले: जाँचें कि मशीन पर डाई का नंबर निर्देशों वाला ही है।",
    },
  },
  glue: {
    extra: {
      he: "לפני SETUP: סוג ההדבקה בהוראות. הקופסה הראשונה נבדקת לפני ריצה.",
      en: "Before SETUP: the gluing type in the instructions. The first box is checked before the run.",
      th: "ก่อน SETUP: ดูชนิดการติดกาวในคำสั่ง ตรวจกล่องแรกก่อนเดินเครื่อง",
      hi: "SETUP से पहले: निर्देशों में ग्लूइंग का प्रकार। रन से पहले पहला बॉक्स जाँचा जाता है।",
    },
  },
  pack: {
    noSetup: true,
    extra: {
      he: "אין SETUP באריזה. קודם [[pk.enter]]: סוג הקרטון וכמה יחידות בקרטון (נשמר לפעם הבאה). אחר כך [[st.boxLabel]] לכל קרטון.",
      en: "No SETUP in packing. First [[pk.enter]]: the carton type and units per carton (kept for next time). Then a [[st.boxLabel]] for every carton.",
      th: "งานแพ็คไม่มี SETUP ก่อนอื่นกด [[pk.enter]]: ชนิดกล่องและจำนวนชิ้นต่อกล่อง (จำไว้ครั้งหน้า) แล้วใช้ [[st.boxLabel]] ทุกกล่อง",
      hi: "पैकिंग में SETUP नहीं। पहले [[pk.enter]]: कार्टन का प्रकार और प्रति कार्टन इकाइयाँ (अगली बार के लिए सहेजा जाता है)। फिर हर कार्टन के लिए [[st.boxLabel]]।",
    },
  },
};

/** חמשת הצעדים של כל כרטיס (לפני הצעד המיוחד של התחנה) */
export const CARD_STEPS = [
  {
    he: "סורקים את השלט, או בוחרים פקע מהתור.",
    en: "Scan the sign, or pick a job from the queue.",
    th: "สแกนป้าย หรือเลือกงานจากคิว",
    hi: "साइन स्कैन करें, या कतार से जॉब चुनें।",
  },
  {
    he: "קוראים [[st.jobInstr]].",
    en: "Read [[st.jobInstr]].",
    th: "อ่าน [[st.jobInstr]]",
    hi: "[[st.jobInstr]] पढ़ें।",
  },
  {
    he: "SETUP ← [[st.startRun]].",
    en: "SETUP → [[st.startRun]].",
    th: "SETUP → [[st.startRun]]",
    hi: "SETUP → [[st.startRun]]।",
  },
  {
    he: "לכל משטח שיוצא: [[st.newPallet]], והשלט על המשטח.",
    en: "Every pallet that leaves: [[st.newPallet]], and the sign on the pallet.",
    th: "ทุกพาเลทที่ออก: [[st.newPallet]] และติดป้ายบนพาเลท",
    hi: "हर निकलने वाला पैलेट: [[st.newPallet]], और साइन पैलेट पर।",
  },
  {
    he: "פסולת: [[st.scrap]]. בסוף: [[st.advance]] ו[[st.release]].",
    en: "Waste: [[st.scrap]]. At the end: [[st.advance]] and [[st.release]].",
    th: "ของเสีย: [[st.scrap]] ตอนจบ: [[st.advance]] และ [[st.release]]",
    hi: "कचरा: [[st.scrap]]। अंत में: [[st.advance]] और [[st.release]]।",
  },
];

export const CARD_FOOT = {
  he: "טעית? לא מתקנים לבד: קוראים למנהל. המדריך המלא: סורקים את ה־QR.",
  en: "Made a mistake? Don't fix it alone: call the manager. The full guide: scan the QR.",
  th: "ทำผิด? อย่าแก้เอง เรียกผู้จัดการ คู่มือฉบับเต็ม: สแกน QR",
  hi: "ग़लती हुई? अकेले ठीक न करें: मैनेजर को बुलाएँ। पूरी गाइड: QR स्कैन करें।",
};
