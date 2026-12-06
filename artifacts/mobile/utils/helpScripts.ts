/**
 * The Help Mode walkthrough scripts — pure data, no React Native imports (unit-tested in the root
 * vitest run). One script per tab page; each step names an ANCHOR the page registers via
 * `useHelpAnchor`, and the overlay spotlights that element with the step's explanation.
 *
 * Steps whose anchor is not currently rendered (conditional UI — notices, on-board bars) are
 * skipped automatically, so scripts can cover everything a page CAN show.
 *
 * `effects` are declarative flags a page may react to while that step is active (none are needed
 * right now; the machinery stays for future conditional views). Pages must treat them as VIEW
 * state only: help mode never writes data.
 */
export type HelpStep = {
  id: string;
  anchor: string;
  title: string;
  text: string;
  effects?: readonly string[];
};

export type HelpPageId = "home" | "insulin" | "food" | "logs" | "chat" | "dashboard";

/** Every effect a script may carry — pages switch on these; the test pins the set. The Food page
 * shows its Estimate Carbs button (hidden while the search field is empty) for its tour step. */
export const HELP_EFFECTS = ["food.estimateVisible"] as const;

const home: HelpStep[] = [
  {
    id: "home.gauge",
    anchor: "home.gauge",
    title: "Your glucose reading",
    text:
      "The big number is the latest reading, in mg/dL. The circle's color follows where the reading sits: green in range, amber above your high line, red when it's low or very high. The soft outer ring pulses at the speed glucose is changing. A slow, calm ripple means steady; a quick red pulse means it's moving fast. Tapping the circle opens a list of the most recent readings with their times.",
  },
  {
    id: "home.trend",
    anchor: "home.trend",
    title: "Direction and movement",
    text:
      "The arrow shows which way glucose is heading: → steady, ↗ or ↘ drifting slowly, a straight up or down arrow moving fast, and a double arrow very fast. The pill under it names the movement, colored by urgency: green when calm, amber when drifting, red when fast. \"Updated\" tells you how fresh the reading is. Tapping here opens Tips for You: patterns from your own numbers, each with Ask Glucose Guardian about this for a plain-language answer in Chat.",
  },
  {
    id: "home.cgmChip",
    anchor: "home.cgmChip",
    title: "Your CGM connection",
    text:
      "This chip is the link to your CGM, Dexcom or FreeStyle Libre. Green means connected, and a small spinner means the app is pulling new readings right now. The line under the name counts down the sensor: days left, warming up, the last day in orange, and the 12-hour grace period in red. Tapping the chip opens the connection screen where you can sign in again or switch devices.",
  },
  {
    id: "home.shortcuts",
    anchor: "home.shortcuts",
    title: "My Shortcuts",
    text: "The buttons you picked, one tap to Log Insulin, Finger Stick, Treated a Low, Log Medicine, Care Plan, Add Entry, Doctor Office, Logs, Messages and more. The Help shortcut starts this tour. Change them on the Dashboard under Shortcuts. Only you see your shortcuts.",
  },
  {
    id: "home.recheck",
    anchor: "home.recheck",
    title: "Recheck timer",
    text: "After you log a treated low, this counts down to the recheck. Your phone also reminds you when it's time. Recheck now opens the finger stick form, and Cancel timer stops it.",
  },
  {
    id: "home.rangeToggle",
    anchor: "home.rangeToggle",
    title: "Time window",
    text: "Choose how much history the graph shows: the last 3, 6, 12, or 24 hours. The highlighted one is what's on screen.",
  },
  {
    id: "home.chart",
    anchor: "home.chart",
    title: "The glucose graph",
    text:
      "The line is colored by zone (green in range, amber above your high line, red when very high or low), and the shading between the line and the blue target line fills in the same colors. Dashed lines are your alert thresholds. Small icons along the target line are logged insulin and meals; tap one to open that entry. Tap the graph to switch to a dotted per-reading view, and press-and-hold to open the slicer, then drag it to read the exact value at any time.",
  },
  {
    id: "home.notices",
    anchor: "home.notices",
    title: "Notices",
    text:
      "When something needs attention it appears here, colored by urgency: a sensor issue, a fast rise or fall, an unusual pattern, or an emergency alert. Each one explains itself and goes away when it's resolved.",
  },
];

const insulin: HelpStep[] = [
  {
    id: "insulin.glucosePill",
    anchor: "insulin.glucosePill",
    title: "Live reading",
    text: "The current glucose and status ride along at the top of this page (and Food, Logs and Chat), so you never dose blind.",
  },
  {
    id: "insulin.selector",
    anchor: "insulin.selector",
    title: "Which insulin",
    text:
      "Pick which insulin you're dosing by tapping it. Picking a long-acting insulin switches this page to the once-a-day basal view. Your pens and vials themselves live in the My Insulin row further down.",
  },
  {
    id: "insulin.inputs",
    anchor: "insulin.inputs",
    title: "Carbs",
    text:
      "Carbs you're about to eat. Tap to type them. Your live glucose feeds the math on its own now; it shows under Correct BG below, where you can also type a meter reading instead. Guidance notes appear right here when they matter, like \"below target. Consider a small snack instead.\".",
  },
  {
    id: "insulin.onBoard",
    anchor: "insulin.onBoard",
    title: "Still working",
    text:
      "These two rings show what's still working: amber is carbs from logged meals, purple is insulin. Each ring empties as your body absorbs, with the amount in the middle and the time left underneath. The calculator counts both automatically so doses never stack, and the rings stay put even at zero.",
  },
  {
    id: "insulin.calc",
    anchor: "insulin.calc",
    title: "How your dose is calculated",
    text:
      "The four pieces of the math: a correction for your current BG, the dose for the carbs, carbs still active, minus insulin still active. Tap any piece to see its exact numbers and the settings behind it. This window tucks away. Tap the Tap to view line, or its info circle, to open or close it any time.",
  },
  {
    id: "insulin.suggest",
    anchor: "insulin.suggest",
    title: "Suggested dose",
    text:
      "The result. The blue badge is the suggested amount. Tap it to adjust before logging; an adjusted dose is marked so the record stays honest.",
  },
  {
    id: "insulin.predict",
    anchor: "insulin.predict",
    title: "Predict",
    text:
      "Draws an AI projection of the next few hours from your own history with similar meals and doses. It only runs when you tap it, and it never changes the suggested dose. It unlocks after your first 7 days with logs, so it has enough of your history to be accurate.",
  },
  {
    id: "insulin.tookDose",
    anchor: "insulin.tookDose",
    title: "I Just Took This Dose",
    text:
      "Logs the shown dose with one tap. It lands in the Log tab, counts as insulin on board, and syncs to your care circle and doctor. The button turns green once it's recorded. If insulin was already logged in the last 2 hours, you'll see Beware of insulin stacking first, with how much is still working, so you can cancel or go ahead.",
  },
  {
    id: "insulin.myInsulin",
    anchor: "insulin.myInsulin",
    title: "My Insulin",
    text:
      "Every pen and vial you've started, side by side: the countdown ring, the name you gave it, and its days left, amber when a change is close. Tap any of them, or the arrow, to open My Insulin, where you start a new pen or vial, fix dates, and see History.",
  },
  {
    id: "insulin.disclaimer",
    anchor: "insulin.disclaimer",
    title: "A reminder",
    text: "The calculator estimates. Your care team's instructions always come first.",
  },
];

/** The Logs tab — the day record, moved out of the Insulin page's old Dose/Log toggle (2026-11-20). */
const logs: HelpStep[] = [
  {
    id: "logs.calendar",
    anchor: "logs.calendar",
    title: "The Logs page",
    text: "The day record of insulin, meals and finger sticks, one day at a time. The calendar button jumps straight to any date.",
  },
  {
    id: "logs.dayNav",
    anchor: "logs.dayNav",
    title: "Day by day",
    text: "Step between days with the arrows: Today, Yesterday, and back as far as your history goes.",
  },
  {
    id: "logs.chart",
    anchor: "logs.chart",
    title: "The day's graph",
    text:
      "The full day, midnight to midnight, with the same zone colors as the Glucose page. Icons on the target line are that day's doses and meals, and a purple pill is medicine given. Tap one to open it. Pinch to zoom into a slice of the day.",
  },
  {
    id: "logs.events",
    anchor: "logs.events",
    title: "Event Log",
    text:
      "Every entry for the day, insulin, meals and medicine together, newest first. Tap an entry to see its details, and to edit or delete it if your role allows. When you edit the time, spin the wheel to the right hour and minute.",
  },
  {
    id: "logs.add",
    anchor: "logs.add",
    title: "Add Entry",
    text:
      "Log something after the fact onto whichever day you're viewing: an insulin dose, a meal, a finger stick, or medicine. Tap the time and spin the hour, minute and AM or PM, like the iPhone alarm. A finger stick shows next to the CGM reading from the same time, so you can see how close the sensor was.",
  },
  {
    id: "logs.addMedicine",
    anchor: "logs.add",
    title: "Log medicine",
    text:
      "Gave Tylenol, a steroid or cough medicine? Add Entry, then Medicine. Tap Scan the bottle to read the barcode, or switch to Label for a pharmacy bottle, then type how much was given. It shows as a purple pill on the graph and in your doctor's reports, so a high with no meal behind it has a reason. It never changes the insulin math.",
  },
];

const food: HelpStep[] = [
  {
    id: "food.scan",
    anchor: "food.scan",
    title: "Scan or take a photo",
    text:
      "The fastest way to log a meal. The camera has two modes on its bottom toggle: Food takes a photo and the AI identifies what's on the plate and estimates the carbs; Barcode shows a blue frame. Hold a package's barcode inside it and the label's nutrition is pulled automatically, with a servings picker for multi-serving packages. If the AI can't read a photo, the photo is kept and you type each food and its carbs yourself; the photo is saved with the meal. On any photo result, Add a food it missed adds anything the AI left out.",
  },
  {
    id: "food.search",
    anchor: "food.search",
    title: "Search by name",
    text:
      "Type any food to estimate its carbs. The button on the right opens your photo library instead, for a picture you already took.",
  },
  {
    id: "food.estimate",
    anchor: "food.estimate",
    title: "Estimate Carbs",
    effects: ["food.estimateVisible"],
    text:
      "Runs the lookup for what you typed. The button appears once you start typing a food. The result card shows the carbs (tap the number to correct it), How many (ate 3 but the photo shows 1? Tap plus and the carbs triple), a spike forecast, and buttons to calculate insulin for it or log it as a meal. Tap the heart to add it to your Favorites. If the app does not know a food, it says so and asks you to type the carbs instead of guessing.",
  },
  {
    id: "food.mealTip",
    anchor: "food.mealTip",
    title: "A tip from your own pattern",
    text:
      "If this meal went over 250 within a couple of hours more than once before, a tip shows here with one-tap protein ideas. Tapping one adds it, with its carbs, to the meal. Tips are ideas, not rules, at most one a day, and parents choose who sees them in Dashboard, A1C.",
  },
  {
    id: "food.mealHigh",
    anchor: "food.mealHigh",
    title: "Meal high heads-up",
    text:
      "If this meal kept you high the last few times, even after extra insulin, this note shows. The calculator then explains what happened and that the meal may need a higher dose up front. It never picks a number or changes the dose. Ask your doctor how much. Turn it off in Dashboard, Insulin Settings.",
  },
  {
    id: "food.quick",
    anchor: "food.quick",
    title: "Quick Lookup",
    text:
      "Recent shows the last foods logged; Favorites shows the ones you saved. Tap a food to look it up again with its carbs. The pencil fixes a log or a favorite's carbs, and the heart adds or removes a favorite.",
  },
  {
    id: "food.seeAll",
    anchor: "food.seeAll",
    title: "See All",
    text:
      "All your favorites. Swipe a row left to delete it; press and drag the ≡ handle to reorder. The first eight are the ones that show on this page.",
  },
];

const chat: HelpStep[] = [
  {
    id: "chat.messages",
    anchor: "chat.messages",
    title: "Messages",
    text:
      "Real people live here: your doctor thread and everyone in the care circle, iMessage-style. The badge counts unread messages.",
  },
  {
    id: "chat.thread",
    anchor: "chat.thread",
    title: "The assistant",
    text:
      "This chat is Glucose Guardian, your built-in assistant. It sees the live reading, the last hour of readings, logged doses and meals, your settings, the time of day, and who's likely with your child (whoever logged last, or the school nurse during school hours), so you can ask things like \"why am I high?\" or \"is she okay to go back to sleep?\" You can also ask it where anything in the app lives or how to use a feature. It explains, but it never changes doses, and it isn't medical advice.",
  },
  {
    id: "chat.history",
    anchor: "chat.history",
    title: "Chat history",
    text:
      "Every day's conversation with the assistant is saved. Tap History to scroll back through past days, or tap the calendar to jump to any date. Only you can see your own chats.",
  },
  {
    id: "chat.suggestions",
    anchor: "chat.suggestions",
    title: "Ready-made questions",
    text: "Common questions, one tap to ask. They change with the situation.",
  },
  {
    id: "chat.input",
    anchor: "chat.input",
    title: "Ask anything",
    text: "Or type your own question and send. Answers arrive right in the thread.",
  },
];

/**
 * The Dashboard tour runs as soon as Help is turned on (the Help button lives here). Steps anchor on
 * whole groups, so a role that doesn't see a group simply skips its step.
 */
const dashboard: HelpStep[] = [
  {
    id: "dashboard.profile",
    anchor: "dashboard.profile",
    title: "Photo and settings",
    text:
      "Tap here for Settings: change the photo, edit the profile, choose Light or Dark, check for updates, or sign out. The photo a parent picks shows on every phone in the care circle, including grandparents, the school nurse and Child Mode.",
  },
  {
    id: "dashboard.glucose",
    anchor: "dashboard.glucose",
    title: "Glucose and dosing",
    text:
      "Insulin Settings holds the carb ratio, target, correction factor, time-of-day overrides, which insulins you use as a pen or a vial, and the Meal high heads-up switch. Activity Log lists every entry. A1C estimates A1C from the last 14, 30 or 90 days of sensor readings and shows how much the sensor was worn. In A1C you can also add lab results by snapping a photo of the report or typing them in, see Ways to help, and choose who sees meal tips.",
  },
  {
    id: "dashboard.shortcuts",
    anchor: "dashboard.shortcuts",
    title: "Shortcuts",
    text: "Pick up to 8 buttons for your Glucose screen, like Log Insulin, Finger Stick, Treated a Low, Log Medicine, Care Plan, Add Entry, Doctor Office, Logs, Messages, Settings or Help. Most of them pop up right on your Glucose screen, so closing them keeps you there. Tap the green plus to add, the red minus to remove, and the arrows to change the order. Each person has their own, and you only see the ones you're allowed to use.",
  },
  {
    id: "dashboard.alerts",
    anchor: "dashboard.alerts",
    title: "Alerts",
    text:
      "Notifications sets which alerts this phone shows. Alert Thresholds sets the low and high lines used for alerts, the graph and its colors. Emergency Contacts are the people a one-tap emergency text goes to.",
  },
  {
    id: "dashboard.care",
    anchor: "dashboard.care",
    title: "Care Team",
    text:
      "Care Circle is where you invite a co-guardian and make access codes for grandparents, sitters, the school nurse, or your child's own phone (a Child code). For the nurse you can set school hours by spinning the time wheel. Doctor Office connects your doctor's portal so they see the same numbers.",
  },
  {
    id: "dashboard.sensor",
    anchor: "dashboard.sensor",
    title: "Sensor",
    text:
      "Counts down your CGM sensor: days left, the warm-up, the last day and Dexcom's 12-hour grace period. Libre fills it in by itself. For Dexcom, tap New sensor when you put one on, or say Yes when the app asks after the warm-up. Tap Scan the sensor and point the camera at the square code on the applicator or box to save its serial number and pairing code. Pick where it went on to rotate spots, keep count of sensors left in the box, and tap Sensor stopped early if it fails, for the maker's free replacement page. Everyone in the circle sees the same countdown and gets a reminder the evening before it ends. The small switch in the corner of the Sensor window hides the countdown on the Glucose page and on this Dashboard row, handy when a sensor ends and you take a break; it only changes this device's screen, nothing is erased, and turning it back on shows the real time left.",
  },
  {
    id: "dashboard.carePlan",
    anchor: "dashboard.carePlan",
    title: "Care Plan",
    text:
      "Write down what caregivers should do: if low, if high, where the glucagon and supplies are, and any notes. Put one step per line. You can also pick how long to wait before rechecking a low. Who to call comes from Emergency Contacts. The school nurse, grandma and anyone with a caregiver code see it right away, with Call buttons. Caregivers can open it from here, from a Care Plan shortcut, or from the nurse's list of students.",
  },
  {
    id: "dashboard.dayRecap",
    anchor: "dashboard.dayRecap",
    title: "Day Recap",
    text:
      "Send the family a recap of your hours: time in range, lows, the highest number, and everything logged, with a short note if you want. Send it now, or have it go out when your school hours end. You'll see when the parents read it.",
  },
  {
    id: "dashboard.handoff",
    anchor: "dashboard.handoff",
    title: "Handoff",
    text:
      "When the school nurse or grandma first opens the app each day, they see a quick catch-up greeted by their own name: the latest number, insulin still working, and one list in time order of today's meals, doses, lows and highs, plus the last long-acting dose. Anything from last night says Yesterday. It fills in by itself. Tap Handoff to see what they'll see, choose who gets the morning catch-up (someone switched off only sees a note you leave them), add a note for everyone or just one caregiver, and see when they read it. When you come back after a while and someone else logged, you'll see While you were away.",
  },
  {
    id: "dashboard.whatsNew",
    anchor: "dashboard.whatsNew",
    title: "What's new",
    text: "Every update and what it added, newest first. After this, tap any tab below to tour that page.",
  },
];

export const HELP_SCRIPTS: Record<HelpPageId, HelpStep[]> = { home, insulin, food, logs, chat, dashboard };

/** Route pathname → script page (expo-router tabs). */
export const HELP_PAGE_FOR_PATH: Record<string, HelpPageId> = {
  "/": "home",
  "/index": "home",
  "/insulin": "insulin",
  "/food": "food",
  "/logs": "logs",
  "/chat": "chat",
  "/dashboard": "dashboard",
};
