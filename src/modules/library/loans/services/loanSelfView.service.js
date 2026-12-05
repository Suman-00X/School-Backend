/* What a borrower (or a parent, for a child) sees of their own loans and library account on
   the self-service routes /library/my-loans and /library/my-fines (AR-CQF-1): the book, dates,
   loan terms, fines and receipts. The desk's fields stay out (data minimisation): the
   librarian's return notes, back-dating and block-override reasons, which staff member issued,
   took back or received a payment or waived a fine, and copy/rule internals. An allowlist, so
   a column added later is not sent to borrowers by default. */

const loan = l =>
  l && {
    id: l.id,
    createdAt: l.createdAt,
    copyId: l.copyId,
    bookId: l.bookId,
    borrowerUserId: l.borrowerUserId,
    itemType: l.itemType,
    /* The loan's terms */
    loanDays: l.loanDays,
    maxRenewals: l.maxRenewals,
    finePerDay: l.finePerDay,
    fineGraceDays: l.fineGraceDays,
    fineCap: l.fineCap,
    issuedOn: l.issuedOn,
    dueDate: l.dueDate,
    returnedOn: l.returnedOn,
    lostOn: l.lostOn,
    foundOn: l.foundOn,
    status: l.status,
    returnCondition: l.returnCondition,
    renewalCount: l.renewalCount,
    lateFine: l.lateFine,
    lostCharge: l.lostCharge,
    damageCharge: l.damageCharge,
    lostChargeReversed: l.lostChargeReversed,
    finePaid: l.finePaid,
    fineWaived: l.fineWaived,
    fineCredited: l.fineCredited,
    fineOutstanding: l.fineOutstanding,
    copy: l.copy && { id: l.copy.id, accessionNumber: l.copy.accessionNumber },
    book: l.book && { id: l.book.id, title: l.book.title, authors: l.book.authors, isbn: l.book.isbn },
    borrower: l.borrower && {
      id: l.borrower.id,
      firstName: l.borrower.firstName,
      lastName: l.borrower.lastName,
      name: l.borrower.name
    },
    fineTotal: l.fineTotal,
    fineIsFinal: l.fineIsFinal,
    isOverdue: l.isOverdue,
    daysOverdue: l.daysOverdue
  };

export const loanSelfView = {
  loan,

  /* A loan with its fine payments and waivers (a renewal's answer) */
  detail: l =>
    l && {
      ...loan(l),
      payments: (l.payments ?? []).map(p => ({
        id: p.id,
        amount: p.amount,
        method: p.method,
        receiptNumber: p.receiptNumber,
        paidAt: p.paidAt,
        reference: p.reference
      })),
      waivers: (l.waivers ?? []).map(w => ({ id: w.id, amount: w.amount, reason: w.reason, waivedAt: w.waivedAt }))
    },

  /* The library account without who entered each credit line */
  account: a => ({
    ...a,
    credits: a.credits.map(c => ({
      id: c.id,
      createdAt: c.createdAt,
      amount: c.amount,
      reason: c.reason,
      loanId: c.loanId,
      paymentId: c.paymentId
    }))
  })
};
