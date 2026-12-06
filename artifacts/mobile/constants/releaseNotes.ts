/**
 * Release notes shown in "What's new" — bundled with the app, so every over-the-air update carries
 * its own notes. NEWEST FIRST.
 *
 * When you publish an update that users will notice, add an entry at the TOP with a new unique `id`
 * (the publish date works; add a suffix like "2026-10-19b" for a second update the same day). After
 * the update installs, each device shows the newest entry once, then it lives in Dashboard →
 * What's new. Bug-fix-only updates don't need an entry.
 *
 * Write for patients and families: short, plain words, what they can now DO and where to find it.
 */
import type { ComponentProps } from "react";
import type { Feather } from "@expo/vector-icons";

export interface ReleaseNoteItem {
  icon: ComponentProps<typeof Feather>["name"];
  title: string;
  body: string;
}

export interface ReleaseNote {
  /** Unique, never reused. */
  id: string;
  /** YYYY-MM-DD, shown as "Oct 19". */
  date: string;
  items: ReleaseNoteItem[];
}

export const RELEASE_NOTES: ReleaseNote[] = [
  {
    id: "2026-12-06",
    date: "2026-12-06",
    items: [
      {
        icon: "toggle-right",
        title: "Quiet the sensor countdown",
        body: "Taking a break from sensors? Sensor ended no longer has to sit on your Glucose page. In Dashboard, Sensor, a small switch in the corner hides the countdown there. Nothing is erased: turn it back on any time, even days later, and your sensor's real time left shows again.",
      },
      {
        icon: "camera",
        title: "Tidier Food page",
        body: "Estimate Carbs now appears once you start typing a food, and while a photo is being read there is just one Analyzing window, with your photo inside it.",
      },
    ],
  },
  {
    id: "2026-12-02b",
    date: "2026-12-02",
    items: [
      {
        icon: "zap",
        title: "Log Medicine shortcut",
        body: "Add a Log Medicine button to your Glucose screen: Dashboard, then Shortcuts. It opens Log Medicine right there, scanner included. Medicine is also in the Add Entry shortcut's list now.",
      },
    ],
  },
  {
    id: "2026-12-02",
    date: "2026-12-02",
    items: [
      {
        icon: "plus-circle",
        title: "Log medicine, and scan the bottle",
        body: "Gave Tylenol, a steroid or cough medicine? On the Logs tab, tap Add Entry, then Medicine. Scan the bottle's barcode, or take a photo of a pharmacy label, and the app fills in the name and strength. Type how much was given and why. It shows as a purple pill on the glucose graph and in your doctor's reports, so a high with no meal behind it has a reason. It never changes the insulin math.",
      },
    ],
  },
  {
    id: "2026-11-20e",
    date: "2026-11-20",
    items: [
      {
        icon: "clock",
        title: "My Insulin gets its own row",
        body: "Your pens and vials now sit in their own My Insulin row under the dose buttons, each with its countdown ring, the name you gave it, and days left. Tap the row to manage them or start a new one. The picker at the top is now just for choosing which insulin you're dosing. The dose math line also says Tap to view now, with a bigger tap area.",
      },
    ],
  },
  {
    id: "2026-11-20d",
    date: "2026-11-20",
    items: [
      {
        icon: "target",
        title: "Insulin page polish",
        body: "What's still working now shows as two small rings beside the carbs box, one for carbs and one for insulin, that empty out as your body absorbs them, with the time left underneath. And the dose math now tucks away. Tap How your dose is calculated, or the little info circle next to it, whenever you want to see the four pieces.",
      },
    ],
  },
  {
    id: "2026-11-20c",
    date: "2026-11-20",
    items: [
      {
        icon: "droplet",
        title: "A simpler Insulin page",
        body: "The Insulin page is now one clean flow. Pick your insulin in the row at the top, where each pen or vial shows its days left, and tap the arrow there to open My Insulin, including Start new insulin and History. Carbs is the only box to fill in. Your live glucose flows into the math on its own, under Correct BG, and tapping that card lets you type a meter number instead. The carbs and insulin still working are two small bars that are always there, one under Carbs and one by the dose buttons.",
      },
    ],
  },
  {
    id: "2026-11-20b",
    date: "2026-11-20",
    items: [
      {
        icon: "layout",
        title: "A cleaner look up top",
        body: "The Insulin, Logs and Food pages now show the Glucose Guardian logo and name at the top, just like Chat, and Food got the same lighter header band as the other pages. The extra glucose trend bubble on Food is gone, since the glucose pill in the corner already shows the live number and trend. The Logs tab also got a calendar style icon so it is easier to tell apart from Chat.",
      },
    ],
  },
  {
    id: "2026-11-20",
    date: "2026-11-20",
    items: [
      {
        icon: "list",
        title: "Logs is now its own tab",
        body: "The day by day record of insulin, meals and finger sticks moved to its own Logs tab at the bottom of the app, between Food and Chat. Everything there works like before, including the day graph, Add Entry and editing. The Insulin page is now just the dose calculator, so the Dose and Log buttons at the top are gone.",
      },
    ],
  },
  {
    id: "2026-11-17c",
    date: "2026-11-17",
    items: [
      {
        icon: "search",
        title: "Smarter food lookup",
        body: "Typing a food now uses the same AI that reads your food photos, so unusual foods and amounts like 2 slices of pizza get real estimates, with fat, protein and how fast the carbs hit. And when the app truly does not know a food, it now says so and asks you to type the carbs from the label, instead of quietly suggesting a number. Photo estimates stopped guessing too.",
      },
    ],
  },
  {
    id: "2026-11-17b",
    date: "2026-11-17",
    items: [
      {
        icon: "trending-up",
        title: "Predictions unlock with your logs",
        body: "The Predict button on the Insulin page now turns on after your first 7 days with logs. Predictions are built from your own history, so this keeps them accurate from the start. The section shows how many days are left. If you have been logging for a week already, nothing changes for you.",
      },
    ],
  },
  {
    id: "2026-11-17",
    date: "2026-11-17",
    items: [
      {
        icon: "help-circle",
        title: "Help Mode, now smoother",
        body: "In Help Mode the whole screen now dims around the one thing being explained, including the area by the tabs at the bottom. The explanation window also stays out of the way of what it is pointing at. And when someone signs in on a device for the very first time, the walkthrough now opens by itself, so new family members can learn the app right away.",
      },
    ],
  },
  {
    id: "2026-11-14",
    date: "2026-11-14",
    items: [
      {
        icon: "zap",
        title: "New readings for everyone, right away",
        body: "Caregivers, the school nurse and co-guardians now get each new reading as fast as the main account does. Opening the app pulls the newest number from Dexcom or Libre, instead of showing the last one for a few minutes.",
      },
    ],
  },
  {
    id: "2026-11-12",
    date: "2026-11-12",
    items: [
      {
        icon: "activity",
        title: "Tidier Glucose screen",
        body: "The Dexcom or Libre chip at the top no longer repeats when readings last came in. That still shows under the arrow, where it says Updated. The sensor countdown stays on the chip.",
      },
    ],
  },
  {
    id: "2026-11-11b",
    date: "2026-11-11",
    items: [
      {
        icon: "trending-up",
        title: "Meal high heads-up",
        body: "If a meal kept you or your child high the last few times, even after extra insulin, the calculator now says so and that it may need a higher dose up front. It never picks a number or changes the dose. Tap See what happened to see those times, and ask your doctor how much. Turn it off or choose what counts as high in Dashboard, Insulin Settings.",
      },
    ],
  },
  {
    id: "2026-11-11",
    date: "2026-11-11",
    items: [
      {
        icon: "target",
        title: "Sensor countdown",
        body: "See how long your CGM sensor has left, right under Dexcom or Libre at the top of the Glucose screen, including the warm-up, the last day and Dexcom's 12-hour grace period. Libre fills it in by itself. For Dexcom, tap New sensor on the Dashboard under Sensor, or say Yes when the app spots a new one.",
      },
      {
        icon: "bell",
        title: "A reminder the night before",
        body: "Everyone in the care circle gets a reminder the evening before a sensor ends, so there's a spare in the bag. Turn it off for your phone under Notifications.",
      },
      {
        icon: "package",
        title: "Sensors left, spots, and failed sensors",
        body: "Keep count of sensors left in the box and get a nudge to reorder, pick where each one went on so you can rotate spots, and if one stops early, the app takes you to the free replacement page.",
      },
      {
        icon: "camera",
        title: "Scan the sensor",
        body: "When you start a new sensor, tap Scan the sensor and point the camera at the square code on the applicator or box. The app picks the sensor type and saves the serial number and pairing code, so they're right there if you need a replacement or have to pair it again. It also warns you if the sensor is past its date.",
      },
    ],
  },
  {
    id: "2026-11-10",
    date: "2026-11-10",
    items: [
      {
        icon: "clipboard",
        title: "Care Plan",
        body: "Parents, write down what caregivers should do for a low or a high, where the glucagon is, and who to call. Find it on the Dashboard. The school nurse, grandma and everyone with a caregiver code see it right away, with Call buttons.",
      },
      {
        icon: "clock",
        title: "Treated a Low, with a recheck timer",
        body: "Log what was given for a low in one tap, and a countdown starts on the Glucose screen. Your phone reminds you when it's time to recheck. Find it in Add Entry or add it as a shortcut. Everyone in the circle sees that the low was treated.",
      },
      {
        icon: "send",
        title: "Day Recap from the school nurse",
        body: "Caregivers can send the family a recap of the school day, now or when school hours end, with a short note. Parents get a notification and a summary: time in range, lows, meals and doses. Nurses also get View and Care Plan buttons on each student.",
      },
    ],
  },
  {
    id: "2026-11-09",
    date: "2026-11-09",
    items: [
      {
        icon: "layers",
        title: "Shortcuts open right on your Glucose screen",
        body: "Log Insulin, Finger Stick, Add Entry, A1C, Doctor Office, Care Circle and Handoff now pop up over your Glucose screen. Close it, and you're still looking at your numbers.",
      },
    ],
  },
  {
    id: "2026-11-08",
    date: "2026-11-08",
    items: [
      {
        icon: "zap",
        title: "Log Insulin and Finger Stick shortcuts",
        body: "Two new shortcuts open straight to the form, no menu in between. Add them on the Dashboard under Shortcuts, and they show on your Glucose screen.",
      },
    ],
  },
  {
    id: "2026-11-03",
    date: "2026-11-03",
    items: [
      {
        icon: "clock",
        title: "A tidier morning catch-up",
        body: "For guardian accounts only. The catch-up your caregivers see is now one list in time order, newest at the top, with lows and highs right where they happened. It covers today since midnight (the last 6 hours if it's opened before 6 AM), always shows the last long-acting dose, and marks anything from last night as Yesterday.",
      },
    ],
  },
  {
    id: "2026-11-01b",
    date: "2026-11-01",
    items: [
      {
        icon: "copy",
        title: "How many?",
        body: "Snapped one waffle but ate three? On the food result, tap plus under How many and the carbs, fat, protein and insulin estimate all multiply. It logs as 3 × Waffle.",
      },
    ],
  },
  {
    id: "2026-11-01",
    date: "2026-11-01",
    items: [
      {
        icon: "plus-circle",
        title: "More shortcuts",
        body: "Add Entry, Settings and Help can now be shortcuts. Add Entry opens straight to logging insulin, food or a finger stick. Set them up on the Dashboard under Shortcuts.",
      },
    ],
  },
  {
    id: "2026-10-31",
    date: "2026-10-31",
    items: [
      {
        icon: "grid",
        title: "Your own shortcuts",
        body: "On the Dashboard, tap Shortcuts (under A1C) to pick up to 8 buttons for your Glucose screen, like Doctor Office, Logs or Messages. Each person picks their own.",
      },
      {
        icon: "list",
        title: "Logs moved",
        body: "The small Logs button on the Glucose screen is gone. Find Logs on the Insulin page, or add it as a shortcut.",
      },
    ],
  },
  {
    id: "2026-10-30",
    date: "2026-10-30",
    items: [
      {
        icon: "toggle-right",
        title: "Choose who gets the catch-up",
        body: "For guardian accounts only. In Dashboard, Handoff, switch the morning catch-up on or off for each caregiver. Someone switched off still gets any note you pick them for.",
      },
    ],
  },
  {
    id: "2026-10-29g",
    date: "2026-10-29",
    items: [
      {
        icon: "repeat",
        title: "Handoff",
        body: "When the school nurse or grandma first opens the app each day, they see a quick catch-up: the latest number, insulin still working, meals and any lows. It fills in by itself.",
      },
      {
        icon: "edit-3",
        title: "Leave a note",
        body: "In Dashboard, Handoff, add a note for everyone or just one caregiver, and see when they read it. Caregivers can leave a note back for you.",
      },
      {
        icon: "home",
        title: "While you were away",
        body: "Back after a while and someone else logged? You'll see what happened since you last looked.",
      },
    ],
  },
  {
    id: "2026-10-29f",
    date: "2026-10-29",
    items: [
      {
        icon: "users",
        title: "Chat knows who's with your child",
        body: "The assistant goes by who logged last, like the school nurse or grandma, and can suggest messaging them. When they're the ones chatting, it just talks with them.",
      },
    ],
  },
  {
    id: "2026-10-29e",
    date: "2026-10-29",
    items: [
      {
        icon: "clock",
        title: "Chat history",
        body: "Your chats with the assistant are now saved by day. Tap History at the top of Chat to read any past day. Only you can see your own chats.",
      },
    ],
  },
  {
    id: "2026-10-29d",
    date: "2026-10-29",
    items: [
      {
        icon: "message-circle",
        title: "A more helpful chat",
        body: "The assistant now reads the live numbers and the last hour of readings, knows the time of day, and talks like a friend who knows diabetes.",
      },
    ],
  },
  {
    id: "2026-10-29b",
    date: "2026-10-29",
    items: [
      {
        icon: "help-circle",
        title: "Help covers everything new",
        body: "Tap Help on the Dashboard for a tour of it, including A1C, lab results and the shared photo. Each tab's tour now covers the newest features too.",
      },
    ],
  },
  {
    id: "2026-10-29",
    date: "2026-10-29",
    items: [
      {
        icon: "clock",
        title: "Spin to pick a time",
        body: "When you log insulin, food or a finger stick, tap the time and spin the hour, minute and AM or PM, just like the iPhone alarm.",
      },
      {
        icon: "image",
        title: "One photo for everyone",
        body: "The photo a parent picks now shows on every phone in the care circle, including grandparents, the school nurse and Child Mode.",
      },
      {
        icon: "smartphone",
        title: "Fits every phone",
        body: "Titles and buttons now fit on smaller iPhones and with larger text turned on. Names, foods and notes start with a capital letter.",
      },
    ],
  },
  {
    id: "2026-10-26",
    date: "2026-10-26",
    items: [
      {
        icon: "activity",
        title: "A truer A1C estimate",
        body: "It now uses the same formula as CGM reports from your doctor, covers 14, 30 or 90 days, and shows how much the sensor was worn.",
      },
      {
        icon: "file-text",
        title: "Lab results",
        body: "In Dashboard, A1C, add a lab result by snapping a photo or typing it in. See the lab A1C next to the app's estimate.",
      },
      {
        icon: "sun",
        title: "Meal tips and ways to help",
        body: "If a meal has run high before, you may see an idea to add some protein, at most once a day. Choose who sees tips under A1C.",
      },
    ],
  },
  {
    id: "2026-10-24",
    date: "2026-10-24",
    items: [
      {
        icon: "droplet",
        title: "Pens and vials",
        body: "In Insulin Settings, tap Pen or Vial. Each list shows only the insulins sold that way. Use both? Pick it under each one.",
      },
      {
        icon: "plus-circle",
        title: "More insulins",
        body: "Added Lyumjev, Admelog, Insulin Lispro, Insulin Aspart, Semglee, Rezvoglar, Humulin 70/30, Novolin 70/30 and Humalog Mix 50/50.",
      },
      {
        icon: "clock",
        title: "My Insulin countdown",
        body: "After you pick one, tell us the day you opened it. The Insulin page shows each one, like Humalog vial or Lantus pen, with the days left from its label.",
      },
    ],
  },
  {
    id: "2026-10-22d",
    date: "2026-10-22",
    items: [
      {
        icon: "check-square",
        title: "Choose what goes in the PDF",
        body: "In Doctor Office, tap the sections you want: daily pattern, each day, food log, insulin log, lows, finger sticks, and more. Your picks are remembered.",
      },
      {
        icon: "eye",
        title: "Preview before you send",
        body: "Tap Preview to flip through every page of the PDF first, then Download PDF to save or send it.",
      },
      {
        icon: "activity",
        title: "A glucose graph for every day",
        body: "The food log now shows each day's glucose with every meal marked on it, so the doctor can see what happened after each meal.",
      },
      {
        icon: "key",
        title: "A Doctor Portal code for your doctor",
        body: "Your PDF includes a one-time code. Your doctor enters it at portal.glucoseguardian.io to see the live data, view only, for 24 hours. You can turn it off in Doctor Office.",
      },
    ],
  },
  {
    id: "2026-10-22c",
    date: "2026-10-22",
    items: [
      {
        icon: "file-text",
        title: "Visit Summary PDF for the doctor",
        body: "Dashboard → Doctor Office. Pick 7, 14, 30, or 90 days and tap Download PDF. It shows time in range, the daily pattern, lows, insulin, and every meal with the glucose before and 2 hours after.",
      },
      {
        icon: "send",
        title: "Send it your way",
        body: "Save the PDF to Files, or send it to the doctor by email, text, or your patient portal like MyChart.",
      },
    ],
  },
  {
    id: "2026-10-22b",
    date: "2026-10-22",
    items: [
      {
        icon: "star",
        title: "A fresh new look",
        body: "The app now uses the Glucose Guardian logo colors, and our logo greets you while the app opens.",
      },
      {
        icon: "x-circle",
        title: "Easier to close",
        body: "The X on every popup and card is now bigger and easier to see.",
      },
      {
        icon: "help-circle",
        title: "Help guide updated",
        body: "Tap Help at the top of the Dashboard for a walk through the newest features.",
      },
    ],
  },
  {
    id: "2026-10-22",
    date: "2026-10-22",
    items: [
      {
        icon: "camera",
        title: "Enter your own carbs on a photo",
        body: "If we can't figure out the carbs from a food photo, the photo stays. Type each food and its carbs, and we'll add them up. The photo is saved with the meal.",
      },
      {
        icon: "plus-circle",
        title: "Add a food it missed",
        body: "On a photo result, tap Add a food it missed to add anything that wasn't counted, like a side or a drink.",
      },
    ],
  },
  {
    id: "2026-10-20b",
    date: "2026-10-20",
    items: [
      {
        icon: "clock",
        title: "Pen countdown",
        body: "On the Insulin page, start a pen when you open it and we'll count down the days until it's time to change it.",
      },
      {
        icon: "bell",
        title: "Pen reminders",
        body: "You'll get a reminder 3 days before, the day before, and the day to change the pen.",
      },
      {
        icon: "alert-triangle",
        title: "Insulin stacking reminder",
        body: "If insulin was logged in the last 2 hours, you'll see how much is still working before you log more.",
      },
    ],
  },
  {
    id: "2026-10-20",
    date: "2026-10-20",
    items: [
      {
        icon: "clock",
        title: "Recent and Favorites",
        body: "Quick Lookup on the Food page now has two tabs: foods you logged lately, and the ones you saved.",
      },
      {
        icon: "heart",
        title: "Edit or favorite in one tap",
        body: "Tap the pencil to fix a log or a favorite's carbs. Tap the heart to add or remove a favorite.",
      },
      {
        icon: "check-circle",
        title: "Your carbs stick",
        body: "When you correct a food's carbs, that's the number it starts from next time.",
      },
    ],
  },
  {
    id: "2026-10-19",
    date: "2026-10-19",
    items: [
      {
        icon: "droplet",
        title: "Log finger sticks",
        body: "On the Log page, tap Add Entry → Finger Stick. We'll compare it with your Dexcom reading from the same moment.",
      },
      {
        icon: "trending-up",
        title: "See them on your graph",
        body: "Finger sticks show as blue drops on the Log graph, next to the Dexcom reading.",
      },
      {
        icon: "zap",
        title: "Check before dosing",
        body: "When the dose calculator suggests checking with a finger stick, tap Enter finger stick to log it right there.",
      },
      {
        icon: "gift",
        title: "What's new",
        body: "After each update you'll see what changed. Past updates are on the Dashboard.",
      },
    ],
  },
];
