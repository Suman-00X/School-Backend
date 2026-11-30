/* A behaviour remark in a student's log book: what kind of entry it is (praise to a serious
   incident), how serious it is, and what it is about. Kinds and severities are database
   enums; categories are each school's own list (behaviour_categories, D-88). */
export const REMARK_KINDS = ["APPRECIATION", "NOTE", "CONCERN", "INCIDENT"];

export const REMARK_KIND_LABELS = {
  APPRECIATION: "Appreciation",
  NOTE: "Note",
  CONCERN: "Concern",
  INCIDENT: "Serious incident"
};

/* Kinds that need a severity; the others must not have one */
export const NEGATIVE_KINDS = ["CONCERN", "INCIDENT"];

export const REMARK_SEVERITIES = ["LOW", "MODERATE", "HIGH", "CRITICAL"];

export const REMARK_SEVERITY_LABELS = { LOW: "Low", MODERATE: "Moderate", HIGH: "High", CRITICAL: "Critical" };

/* These also tell the principal and the class teacher (in-app) */
export const ESCALATED_SEVERITIES = ["HIGH", "CRITICAL"];

/* Merit points on one entry: earned for appreciation (0..MAX), lost for a concern or an
   incident (-MAX..0), none for a note */
export const MAX_POINTS = 50;

/* Which kinds a category suits: POSITIVE ones praise, NEGATIVE ones record a problem,
   NEUTRAL ones fit any entry. A note takes any category. */
export const CATEGORY_POLARITIES = ["POSITIVE", "NEGATIVE", "NEUTRAL"];

export const POLARITY_KINDS = {
  POSITIVE: ["APPRECIATION", "NOTE"],
  NEGATIVE: ["NOTE", "CONCERN", "INCIDENT"],
  NEUTRAL: REMARK_KINDS
};

/* Every school starts with these (0053 for existing schools, on first use for new ones);
   key: stable, so the seed never repeats. defaultPoints: earned or lost by default. */
export const DEFAULT_CATEGORIES = [
  { key: "DISCIPLINE", label: "Discipline", polarity: "NEUTRAL", defaultPoints: 2 },
  { key: "PUNCTUALITY", label: "Punctuality", polarity: "NEUTRAL", defaultPoints: 1 },
  { key: "UNIFORM", label: "Uniform & grooming", polarity: "NEUTRAL", defaultPoints: 1 },
  { key: "CLASSWORK", label: "Classwork & homework", polarity: "NEUTRAL", defaultPoints: 2 },
  { key: "PARTICIPATION", label: "Participation", polarity: "NEUTRAL", defaultPoints: 2 },
  { key: "RESPECT", label: "Respect & manners", polarity: "NEUTRAL", defaultPoints: 2 },
  { key: "KINDNESS", label: "Kindness & teamwork", polarity: "POSITIVE", defaultPoints: 3 },
  { key: "LEADERSHIP", label: "Leadership", polarity: "POSITIVE", defaultPoints: 3 },
  { key: "SAFETY", label: "Safety", polarity: "NEUTRAL", defaultPoints: 3 },
  { key: "OTHER", label: "Other", polarity: "NEUTRAL", defaultPoints: 1 }
].map((category, index) => ({ ...category, sortOrder: (index + 1) * 10 }));

/* Follow-up actions on an entry. Action types are suggestions: any text is kept. */
export const FOLLOW_UP_STATUSES = ["OPEN", "DONE", "CANCELLED"];

export const FOLLOW_UP_ACTION_TYPES = [
  "Parent call",
  "Parent meeting",
  "Counselling",
  "Detention",
  "Warning letter",
  "Suspension",
  "Other"
];

/* Students to watch: concerns and incidents in the last WATCH_DAYS days against the
   WATCH_DAYS before */
export const WATCH_DAYS = 30;
export const WATCH_LIMIT = 10;
