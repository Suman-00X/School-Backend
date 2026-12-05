/* Text matched literally inside a regular expression (MongoDB $regex searches): "a.b" -> "a\.b" */
export const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
