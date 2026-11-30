import { htmlToPdf } from "../../../../common/export/htmlPdf.js";
import { sanitizeCss, sanitizeHtml } from "../../../../common/export/htmlSanitize.js";
import { htmlDocument, renderTemplate } from "../../../../common/export/htmlTemplate.js";
import { certificateDataService } from "./certificateData.service.js";

/* A format filled with a certificate's values: the HTML document, or its PDF. The filled
   document is cut down to the allowlist every time (a version saved before formats were
   checked, or a value used as an image source, loads nothing and runs nothing: AR-C2A-7). */
export const certificateRenderService = {
  document: async (ctx, format, values, { title = format.name } = {}) => {
    const logo = await certificateDataService.logo(ctx);
    return htmlDocument({
      title,
      css: sanitizeCss(format.css ?? "").css,
      body: sanitizeHtml(renderTemplate(format.html, { ...values, school: { ...values.school, logo } })).html
    });
  },

  pdf: async (ctx, format, values, options) =>
    htmlToPdf(await certificateRenderService.document(ctx, format, values, options))
};
