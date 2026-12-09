/* Messages captured by the `memory` email/SMS/WhatsApp drivers (tests).
   emailError: set to an Error to make the memory email driver throw it (a provider refusal) */
export const outbox = {
  emailError: null,
  email: [],
  sms: [],
  whatsapp: [],
  clear() {
    this.email.length = 0;
    this.sms.length = 0;
    this.whatsapp.length = 0;
  }
};
