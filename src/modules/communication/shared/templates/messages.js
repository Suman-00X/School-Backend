/* Message wording in one place (English). For other languages, add a locale
   map here and pick it from the school's settings. */

import { formatDay, plural, schoolFormatter } from "../../../../common/utils/format.util.js";
import { addDays } from "../../../../common/utils/date.util.js";

/* Amounts and times follow the school's settings: callers pass `format`, the school's
   formatter (tenant.service.js schoolFormat, or schoolFormatter(tenant)); without one, India's.
   In SMS and WhatsApp template variables amounts are plain characters ("Rs 1,500", format.plainMoney). */
const INDIA = schoolFormatter();

/* SMS and WhatsApp send registered templates (communication/shared/constants/messageTemplates.js):
   `template: { key, variables }`; {school} is filled by the dispatcher */
const template = (key, variables) => ({ template: { key, variables } });

/* "2026-07-31" -> "31 Jul 2026" (a calendar date: no time zone shift) */
const dayText = formatDay;

/* When it was, against the school's today: "today", "yesterday" or "on 31 Jul 2026" */
const whenText = (date, today) =>
  date === today ? "today" : today && date === addDays(today, -1) ? "yesterday" : `on ${dayText(date)}`;

export const messages = {
  /* `today` is the school's date: the title says "today" only when the register is today's */
  attendanceAbsent: ({ studentName, date, today }) => ({
    title: `${studentName} was absent ${whenText(date, today)}`,
    body: `${studentName} was marked absent on ${dayText(date)}. Please contact the school if this is unexpected.`,
    ...template("ATTENDANCE_ABSENT", { student: studentName, date: dayText(date) })
  }),

  /* Two-session attendance: one alert per session missed */
  attendanceAbsentSession: ({ studentName, date, session, today }) => ({
    title: `${studentName} was absent in the ${session} session${date === today ? "" : ` ${whenText(date, today)}`}`,
    body: `${studentName} was marked absent in the ${session} session on ${dayText(date)}. Please contact the school if this is unexpected.`,
    ...template("ATTENDANCE_ABSENT_SESSION", { student: studentName, session, date: dayText(date) })
  }),

  /* Period-wise attendance: one alert per day, on the first absence */
  attendanceAbsentPeriods: ({ studentName, date, periods, today }) => ({
    title: `${studentName} missed ${periods.length === 1 ? "a class" : `${periods.length} classes`} ${whenText(date, today)}`,
    body: `${studentName} was marked absent in ${periods.join(", ")} on ${dayText(date)}. Please contact the school if this is unexpected.`,
    /* "Period 3 (Maths)" -> "periods 3, 5" (a template variable holds 30 characters) */
    ...template("ATTENDANCE_ABSENT_PERIODS", {
      student: studentName,
      periods: `period${periods.length === 1 ? "" : "s"} ${periods.map(p => /\d+/.exec(p)?.[0] ?? p).join(", ")}`,
      date: dayText(date)
    })
  }),

  /* To a teacher, in the evening: registers of the day they answer for that nobody took */
  registersMissed: ({ date, registers }) => ({
    title: `${registers.length === 1 ? "1 attendance register was" : `${registers.length} attendance registers were`} not taken on ${dayText(date)}`,
    body: `Nobody took ${registers.length === 1 ? "this register" : "these registers"} you are responsible for on ${dayText(date)}: ${registers.join(", ")}. Please take ${registers.length === 1 ? "it" : "them"} while the register is still open.`
  }),

  /* To parents, once when their child's attendance for the year falls under the school's threshold */
  attendanceLow: ({ studentName, percentage, threshold, recover }) => ({
    title: `${studentName}'s attendance is below ${threshold}%`,
    body: `${studentName}'s attendance this year is ${percentage}%, below the ${threshold}% the school expects.${
      recover ? ` Attending the next ${recover} without a break brings it back to ${threshold}%.` : ""
    } Please talk to the class teacher if there is a reason for the absences.`,
    ...template("ATTENDANCE_LOW", { student: studentName, percentage, threshold })
  }),

  /* To a class teacher (or deputy), once a day at most: their students who fell under the threshold */
  attendanceLowDigest: ({ threshold, students }) => ({
    title: `${students.length === 1 ? "1 student" : `${students.length} students`} fell below ${threshold}% attendance`,
    body: `Attendance for the year is now below ${threshold}% for: ${students.join(", ")}. Their parents have been told. Please follow up with them.`
  }),

  resultsPublished: ({ examName }) => ({
    title: `${examName} results are out`,
    body: `Results for ${examName} have been published. Open the report card to see the marks.`,
    sms: `${examName} results are published. Check the school app for the report card.`
  }),

  resultsRevised: ({ examName }) => ({
    title: `${examName} results were updated`,
    body: `The school published a corrected version of the ${examName} results, and your report card changed. Open it to see the marks.`,
    sms: `${examName} results were corrected. Check the school app for the updated report card.`
  }),

  admitCardIssued: ({ studentName, examName }) => ({
    title: `${studentName}'s admit card for ${examName} is ready`,
    body: `The admit card for ${examName} has been issued. Open it in the school app to see the date sheet and print it.`,
    sms: `Admit card for ${examName} is issued for ${studentName}. Download it from the school app.`
  }),

  invoiceIssued: ({ studentName, invoiceNumber, total, dueDate, format = INDIA }) => ({
    title: `New fee invoice ${invoiceNumber}`,
    body: `An invoice of ${format.money(total)} for ${studentName} is due on ${format.date(dueDate)}.`,
    sms: `Fee invoice ${invoiceNumber} of ${format.money(total)} for ${studentName} is due on ${format.date(dueDate)}.`
  }),

  /* credit: the part that was more than the invoice's balance, kept for later fees */
  refundProcessed: ({ studentName, amount, refundNumber, receiptNumber, toOriginal, format = INDIA }) => ({
    title: `Refund processed (${refundNumber})`,
    body:
      (receiptNumber
        ? `${format.money(amount)} from payment ${receiptNumber} for ${studentName}'s fees has been refunded (${refundNumber}).`
        : `${format.money(amount)} of ${studentName}'s fee credit has been paid back (${refundNumber}).`) +
      (toOriginal
        ? " It goes back to the card, UPI or bank account that paid; banks usually take 5–7 working days."
        : "")
  }),

  /* To administrators: someone asked to pay money back */
  refundRequested: ({ amount, receiptNumber, studentName, requesterName, reason, format = INDIA }) => ({
    title: `A refund of ${format.money(amount)} needs your approval`,
    body:
      `${requesterName} asked to refund ${format.money(amount)} ${receiptNumber ? `of payment ${receiptNumber}` : "of the credit"} for ${studentName}` +
      `${reason ? `: "${reason}"` : ""}. Approve or reject it under Finance > Refunds. No money moves until you approve.`
  }),

  /* To the person who asked */
  refundDecided: ({ refundNumber, amount, approved, pending, deciderName, reason, format = INDIA }) => ({
    title: approved ? `Refund ${refundNumber} approved` : `Refund request of ${format.money(amount)} rejected`,
    body: approved
      ? `${deciderName} approved refund ${refundNumber} of ${format.money(amount)}. ` +
        (pending ? "The payment gateway is completing it." : "It has been paid back.")
      : `${deciderName} rejected your refund request of ${format.money(amount)}: ${reason}. No money was paid back.`
  }),

  paymentReceived: ({ studentName, amount, receiptNumber, credit = 0, format = INDIA }) => ({
    title: `Payment received (${receiptNumber})`,
    body:
      `We received ${format.money(amount)} towards ${studentName}'s fees. Receipt ${receiptNumber}.` +
      (credit > 0
        ? ` ${format.money(credit)} of it was more than the balance and is kept as credit for later fees.`
        : ""),
    ...template("PAYMENT_RECEIVED", {
      amount: format.plainMoney(amount),
      student: studentName,
      receipt: receiptNumber
    })
  }),

  /* To administrators and accountants */
  paymentNeedsReview: ({ studentName, invoiceNumber, reason }) => ({
    title: `An online payment for ${invoiceNumber} needs checking`,
    body:
      `${reason}. It was not recorded as paid for ${studentName}. ` +
      "Check it with the gateway's dashboard; it is listed under Finance > Payments (Needs review)."
  }),

  feeReminder: ({ studentName, invoiceNumber, balance, dueDate, overdue, format = INDIA }) => ({
    title: overdue ? `Fee overdue: ${invoiceNumber}` : `Fee due soon: ${invoiceNumber}`,
    body: overdue
      ? `${format.money(balance)} for ${studentName} was due on ${format.date(dueDate)} and is overdue. Late fees may apply.`
      : `${format.money(balance)} for ${studentName} is due on ${format.date(dueDate)}.`,
    ...template("FEE_REMINDER", {
      status: overdue ? "Overdue" : "Due",
      amount: format.plainMoney(balance),
      student: studentName,
      invoice: invoiceNumber,
      date: format.date(dueDate)
    })
  }),

  homeworkAssigned: ({ subjectName, title, dueDate, format = INDIA }) => ({
    title: `New ${subjectName} homework: ${title}`,
    body: `${title} is due on ${format.date(dueDate)}. Open the app to see the details and attachments.`
  }),

  homeworkGraded: ({ title, status, marksAwarded, maxMarks }) => ({
    title: status === "RETURNED" ? `Homework returned: ${title}` : `Homework graded: ${title}`,
    body:
      status === "RETURNED"
        ? `Your teacher returned "${title}" for changes. Please resubmit.`
        : `"${title}" has been graded${marksAwarded !== null && marksAwarded !== undefined ? `: ${marksAwarded}/${maxMarks}` : ""}.`
  }),

  /* Student leave: the class teacher hears of a request; the family of the decision */
  studentLeaveRequested: ({ studentName, sectionName, dates, reasonLabel }) => ({
    title: `Leave request: ${studentName} (${sectionName})`,
    body: `${studentName}'s parent asked for leave on ${dates} (${reasonLabel}). Open Attendance › Leave requests to approve or reject it.`
  }),

  studentLeaveDecided: ({ studentName, dates, approved, note }) => ({
    title: approved ? `Leave approved for ${studentName}` : `Leave not approved for ${studentName}`,
    body: approved
      ? `The school approved ${studentName}'s leave on ${dates}.${note ? ` Note: ${note}` : ""}`
      : `The school did not approve ${studentName}'s leave on ${dates}. Reason: ${note}`
  }),

  studentLeaveCancelled: ({ studentName, sectionName, dates }) => ({
    title: `Leave withdrawn: ${studentName} (${sectionName})`,
    body: `${studentName}'s parent cancelled the approved leave on ${dates}; the student is expected in school.`
  }),

  /* Appreciation reads as praise; other kinds ask the family to read and acknowledge it */
  behaviourRemark: ({ studentName, kind, kindLabel, categoryLabel, occurredOn: on, format = INDIA }) =>
    kind === "APPRECIATION"
      ? {
          title: `Appreciation for ${studentName}`,
          body: `A teacher appreciated ${studentName} (${categoryLabel}) on ${format.date(on)}. Open the behaviour log to read it.`
        }
      : {
          title: `${kindLabel} recorded for ${studentName}`,
          /* Every entry waits for a parent's acknowledgement (D-81), notes too */
          body: `A teacher wrote a remark about ${studentName} (${categoryLabel}) on ${format.date(on)}. Please read it in the behaviour log and acknowledge it.`
        },

  /* A high or critical concern or incident, to the principal and the class teacher */
  behaviourEscalated: ({
    studentName,
    sectionName,
    kindLabel,
    severityLabel,
    categoryLabel,
    occurredOn: on,
    format = INDIA
  }) => ({
    title: `${severityLabel} ${kindLabel.toLowerCase()}: ${studentName}${sectionName ? ` (${sectionName})` : ""}`,
    body: `A teacher recorded a ${severityLabel.toLowerCase()}-severity ${kindLabel.toLowerCase()} (${categoryLabel}) on ${format.date(on)}. Open the behaviour log to read it and decide on a follow-up.`
  }),

  /* A follow-up on a behaviour remark, to the member of staff it is assigned to */
  behaviourFollowUpAssigned: ({ studentName, actionType, dueDate, format = INDIA }) => ({
    title: `Follow-up for you: ${actionType} (${studentName})`,
    body: `You have a behaviour follow-up for ${studentName}${dueDate ? `, due ${format.date(dueDate)}` : ""}. Open Behaviour › Follow-ups to see it.`
  }),

  /* A reminder or note in the daily diary: to the whole section, or to one family */
  diaryEntry: ({ kindLabel, sectionName, studentName, date, preview, format = INDIA }) =>
    studentName
      ? {
          title: `Diary note about ${studentName}`,
          body: `${preview} (${format.date(date)}). Open the diary to read it and sign.`
        }
      : {
          title: `${kindLabel} in ${sectionName}'s diary`,
          body: `${preview} (${format.date(date)}). Open the diary to read it and sign.`
        },

  /* A parent signed the diary with a note to the teacher */
  diaryParentNote: ({ studentName, date, preview, format = INDIA }) => ({
    title: `Diary note from ${studentName}'s parent`,
    body: `"${preview}" (diary of ${format.date(date)}).`
  }),

  lowStock: ({ itemName, stockOnHand, reorderLevel, unit }) => ({
    title: `Low stock: ${itemName}`,
    body: `Only ${stockOnHand} ${unit} of ${itemName} left (reorder level ${reorderLevel}). Time to restock.`
  }),

  substitutionAssigned: ({ date, periodName, startTime, sectionName, absentTeacher, what, format = INDIA }) => ({
    title: `Substitution: ${periodName} of ${sectionName} on ${format.date(date)}`,
    body: `Please take ${periodName} (${format.time(startTime)}) of ${sectionName} on ${format.date(date)}: ${what}, in place of ${absentTeacher}.`
  }),

  substitutionCancelled: ({ date, periodName, sectionName, format = INDIA }) => ({
    title: `Substitution cancelled: ${periodName} of ${sectionName} on ${format.date(date)}`,
    body: `You no longer need to take ${periodName} of ${sectionName} on ${format.date(date)}.`
  }),

  /* A staff message or announcement sent by SMS or WhatsApp: the template points to the app */
  staffMessageTemplate: (type, title) => template(type, { title }),

  /* To administrators: a channel's monthly limit stopped messages */
  messagingLimitReached: ({ channel, month, cap, format = INDIA }) => {
    const name = { SMS: "SMS", WHATSAPP: "WhatsApp", EMAIL: "email" }[channel] ?? channel;
    return {
      title: `Monthly ${name} limit reached`,
      body: `The school has sent its ${plural(cap, `${name} message`)} allowed for ${format.month(month)}. Further ${name} messages this month are not sent (they stay in the app). Ask the platform to raise the limit, or see the usage under Communication › Messaging.`
    };
  },

  importCompleted: ({ label = "Student", succeeded, skipped = 0, failed }) => ({
    title: `${label} import finished`,
    body:
      label === "Student"
        ? `${plural(succeeded, "student")} admitted, ${plural(failed, "row")} need attention.${skipped ? ` ${skipped} already in the school were skipped.` : ""} Open the import to see the report.`
        : `${plural(succeeded, "row")} imported, ${skipped} already in the school skipped, ${failed} need attention. Open the import to see the report.`
  }),

  /* Helpdesk. To handlers, an anonymous raiser is never named (raiserName null). */
  helpdeskTicketRaised: ({ ticketNumber, subject, typeLabel, categoryName, raiserName }) => ({
    title: `New ticket ${ticketNumber}: ${subject}`,
    body: `${typeLabel} in ${categoryName}, raised ${raiserName ? `by ${raiserName}` : "anonymously"}. Open Helpdesk › Queue to pick it up.`
  }),

  helpdeskTicketAssigned: ({ ticketNumber, subject, categoryName }) => ({
    title: `Ticket ${ticketNumber} assigned to you`,
    body: `"${subject}" (${categoryName}) is yours to work on. Open Helpdesk › Queue › Assigned to me.`
  }),

  helpdeskTicketTransferred: ({ ticketNumber, subject, from, to }) => ({
    title: `Ticket ${ticketNumber} moved to ${to}`,
    body: `"${subject}" was moved from ${from} to ${to}. Open Helpdesk › Queue to pick it up.`
  }),

  helpdeskReplyToRaiser: ({ ticketNumber, subject, authorName }) => ({
    title: `Reply on your ticket ${ticketNumber}`,
    body: `${authorName} replied on "${subject}". Open Helpdesk to read it and answer.`
  }),

  helpdeskReplyFromRaiser: ({ ticketNumber, subject, raiserName }) => ({
    title: `New reply on ticket ${ticketNumber}`,
    body: `${raiserName ?? "The raiser"} replied on "${subject}".`
  }),

  /* To the raiser, when a handler moves their ticket on */
  helpdeskStatusChanged: ({ ticketNumber, subject, status, note, reopenDays }) =>
    ({
      IN_PROGRESS: {
        title: `Your ticket ${ticketNumber} is being worked on`,
        body: `The school is working on "${subject}".${note ? ` Note: ${note}` : ""}`
      },
      ON_HOLD: {
        title: `Your ticket ${ticketNumber} needs your reply`,
        body: `About "${subject}": ${note} Reply on the ticket so the school can carry on.`
      },
      RESOLVED: {
        title: `Your ticket ${ticketNumber} is resolved`,
        body: `"${subject}": ${note} If the problem is not solved, reopen the ticket within ${reopenDays} days.`
      },
      CLOSED: {
        title: `Your ticket ${ticketNumber} was closed`,
        body: `"${subject}" was closed.${note ? ` ${note}` : ""}`
      }
    })[status],

  helpdeskTicketReopened: ({ ticketNumber, subject, raiserName }) => ({
    title: `Ticket ${ticketNumber} reopened`,
    body: `${raiserName ?? "The raiser"} reopened "${subject}": it needs another look.`
  }),

  helpdeskTicketWithdrawn: ({ ticketNumber, subject, raiserName }) => ({
    title: `Ticket ${ticketNumber} withdrawn`,
    body: `${raiserName ?? "The raiser"} withdrew "${subject}"; nothing more is needed.`
  })
};
