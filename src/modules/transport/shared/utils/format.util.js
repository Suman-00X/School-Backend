/* Display helpers shared by the transport submodules */

/* Route R1 (or the name when a route has no code) */
export const routeLabel = route => `Route ${route.code ?? route.name}`;

/* "Class 1-A" */
export const classSection = section => (section ? `${section.class?.className ?? ""}-${section.sectionName}` : null);
