/* The fixed texts sent by SMS and WhatsApp (AUD-033). Indian operators deliver a commercial SMS
   only when its exact text is a template registered on a DLT platform under the sender's
   principal entity, with {#var#} for each variable; WhatsApp starts conversations only with
   templates approved in WhatsApp Manager, with {{1}}, {{2}}… The bodies below are what is
   registered: the code fills the variables, never anything else, so the text always matches.

   key -> { label, channels, body ({name} = a variable), variables (in order), usedFor }
   Each variable holds at most VARIABLE_MAX characters (the DLT limit); longer values are cut.
   Changing a body means registering it again (a new template id): add a new key instead. */
export const TEMPLATE_CHANNELS = ["SMS", "WHATSAPP"];
export const VARIABLE_MAX = 30;

export const MESSAGE_TEMPLATES = {
  OTP: {
    label: "Sign-in code",
    channels: ["SMS"],
    body: "{code} is your sign-in code for {school}. It is valid for {minutes} minutes. Do not share it with anyone.",
    variables: ["code", "school", "minutes"],
    usedFor: "Sign-in by mobile number"
  },
  ACCOUNT_INVITE: {
    label: "Set-password invitation",
    channels: ["SMS"],
    body: "{school}: your sign-in is ready. Set your password with the link sent to your email; it works once, within {days} days.",
    variables: ["school", "days"],
    usedFor: "Administrator invitations from the admin console (the link itself goes by email only)"
  },
  ATTENDANCE_ABSENT: {
    label: "Absent today",
    channels: ["SMS", "WHATSAPP"],
    body: "{school}: {student} was marked absent on {date}. Please contact the school if this is unexpected.",
    variables: ["school", "student", "date"],
    usedFor: "Absence alerts (daily attendance)"
  },
  ATTENDANCE_ABSENT_SESSION: {
    label: "Absent in a session",
    channels: ["SMS", "WHATSAPP"],
    body: "{school}: {student} was marked absent in the {session} session on {date}.",
    variables: ["school", "student", "session", "date"],
    usedFor: "Absence alerts (forenoon and afternoon attendance)"
  },
  ATTENDANCE_ABSENT_PERIODS: {
    label: "Absent in periods",
    channels: ["SMS", "WHATSAPP"],
    body: "{school}: {student} was marked absent in {periods} on {date}.",
    variables: ["school", "student", "periods", "date"],
    usedFor: "Absence alerts (period-wise attendance)"
  },
  ATTENDANCE_LOW: {
    label: "Low attendance",
    channels: ["SMS", "WHATSAPP"],
    body: "{school}: {student}'s attendance is {percentage}%, below the required {threshold}%. Please contact the school.",
    variables: ["school", "student", "percentage", "threshold"],
    usedFor: "Low-attendance warnings"
  },
  FEE_REMINDER: {
    label: "Fee reminder",
    channels: ["SMS", "WHATSAPP"],
    body: "{school}: {status}: {amount} for {student} ({invoice}), due {date}.",
    variables: ["school", "status", "amount", "student", "invoice", "date"],
    usedFor: "Fee reminders (due soon and overdue)"
  },
  PAYMENT_RECEIVED: {
    label: "Payment received",
    channels: ["SMS", "WHATSAPP"],
    body: "{school}: Received {amount} for {student}. Receipt {receipt}. Thank you.",
    variables: ["school", "amount", "student", "receipt"],
    usedFor: "Fee payment receipts"
  },
  ANNOUNCEMENT: {
    label: "New notice",
    channels: ["SMS", "WHATSAPP"],
    body: "{school}: New notice: {title}. Please read it in the school app.",
    variables: ["school", "title"],
    usedFor: "Announcements sent by SMS or WhatsApp (the notice itself is read in the app)"
  },
  MESSAGE: {
    label: "New message",
    channels: ["SMS", "WHATSAPP"],
    body: "{school}: You have a new message: {title}. Please read it in the school app.",
    variables: ["school", "title"],
    usedFor: "Messages from the school sent by SMS or WhatsApp"
  }
};

export const TEMPLATE_KEYS = Object.keys(MESSAGE_TEMPLATES);

/* The body as registered: DLT ({#var#}) or WhatsApp ({{1}}, {{2}}…) */
export const registeredBody = (key, channel) => {
  const { body, variables } = MESSAGE_TEMPLATES[key];
  return body.replace(/\{(\w+)\}/g, (_, name) =>
    channel === "WHATSAPP" ? `{{${variables.indexOf(name) + 1}}}` : "{#var#}"
  );
};

/* The text sent, from the variables -> { text, variables: [{ name, value }] } */
export const renderTemplate = (key, values) => {
  const { body, variables } = MESSAGE_TEMPLATES[key];
  const filled = variables.map(name => {
    const raw = String(values?.[name] ?? "").trim();
    return { name, value: raw.length > VARIABLE_MAX ? `${raw.slice(0, VARIABLE_MAX - 1)}…` : raw };
  });
  const byName = Object.fromEntries(filled.map(({ name, value }) => [name, value]));
  return { text: body.replace(/\{(\w+)\}/g, (_, name) => byName[name] ?? ""), variables: filled };
};

/* Notification types whose outbound channels a school may put in a fallback order
   (WhatsApp, then SMS, then email…): the parents' messages that matter most */
export const ROUTABLE_TYPES = [
  "ATTENDANCE_ABSENT",
  "ATTENDANCE_LOW",
  "FEE_REMINDER",
  "PAYMENT_RECEIVED",
  "ANNOUNCEMENT",
  "MESSAGE"
];
