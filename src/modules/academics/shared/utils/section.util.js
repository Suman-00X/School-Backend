/* How a section is named on screens and in messages: "Class 6-A" (the class must be loaded
   with the section: { sectionName, class: { className } }) */
// eslint-disable-next-line no-restricted-syntax -- the one definition other files import
export const sectionLabel = section => `${section.class?.className}-${section.sectionName}`;
