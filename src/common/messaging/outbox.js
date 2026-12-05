/* Messages captured by the `memory` email/SMS/WhatsApp drivers (tests) */
export const outbox = {
  email: [],
  sms: [],
  whatsapp: [],
  clear() {
    this.email.length = 0;
    this.sms.length = 0;
    this.whatsapp.length = 0;
  }
};
