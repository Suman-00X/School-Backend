/* helpdesk/faqs: the knowledge base. Managers write FAQs per audience and category; everyone
   reads the published ones, and sees matching ones before raising a ticket. */
export { default as faqRoutes, readerFaqRoutes } from "./routes/faq.routes.js";
export { faqService } from "./services/faq.service.js";
