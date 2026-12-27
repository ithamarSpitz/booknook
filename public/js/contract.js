export const SHELF_KINDS = Object.freeze({
  READING: "reading",
  READ: "read",
  WANT: "want",
  STOPPED: "stopped",
  CUSTOM: "custom",
});

export const FUNCTIONS = Object.freeze({
  ADD_BOOK: "add-book",
  BOOK_DETAILS: "book-details",
  SEARCH_ENGLISH: "search-english",
  GENRE_HINT: "genre-hint",
  HEBREW_CANDIDATES: "hebrew-candidates",
  LINK_EDITION: "link-edition",
  MATCH_BY_AUTHOR: "match-by-author",
  INVITE_USER: "invite-user",
  RECOMMENDATIONS: "recommendations",
  WHERE_TO_GET: "where-to-get",
});

export const ROUTES = Object.freeze({
  LIBRARY: "#library",
  RECOMMENDATIONS: "#recs",
  REMOVED: "#removed",
  GENRES: "#genres",
  SEARCH: "#search",
  SETTINGS: "#settings",
  INVITE: "#invite",
  FIX: "#fix",
  LOGIN: "#login",
});

export const RPCS = Object.freeze({
  MOVE_BOOK: Object.freeze({
    name: "move_book",
    params: Object.freeze(["p_simania_id", "p_to_shelf", "p_to_position"]),
  }),
  MOVE_SHELF: Object.freeze({
    name: "move_shelf",
    params: Object.freeze(["p_shelf_id", "p_to_position"]),
  }),
  DELETE_SHELF: Object.freeze({
    name: "delete_shelf",
    params: Object.freeze(["p_shelf_id"]),
  }),
  REMOVE_BOOK: Object.freeze({
    name: "remove_book",
    params: Object.freeze(["p_simania_id"]),
  }),
  SET_RATING: Object.freeze({
    name: "set_rating",
    params: Object.freeze(["p_simania_id", "p_rating"]),
  }),
  DISMISS_WORK: Object.freeze({
    name: "dismiss_work",
    params: Object.freeze(["p_work_id", "p_kind"]),
  }),
  RESTORE_WORK: Object.freeze({
    name: "restore_work",
    params: Object.freeze(["p_work_id"]),
  }),
  SET_GENRE_PREFERENCE: Object.freeze({
    name: "set_genre_preference",
    params: Object.freeze(["p_genre_key", "p_label", "p_state"]),
  }),
  SET_GENRE_SHELF_COUNT: Object.freeze({
    name: "set_genre_shelf_count",
    params: Object.freeze(["p_count"]),
  }),
  CREATE_FIX_REPORT: Object.freeze({
    name: "create_fix_report",
    params: Object.freeze(["p_kind", "p_title", "p_body", "p_image_path"]),
  }),
  APPROVE_FIX_PROPOSAL: Object.freeze({
    name: "approve_fix_proposal",
    params: Object.freeze(["p_report_id"]),
  }),
  MARK_FIX_REPORT_SEEN: Object.freeze({
    name: "mark_fix_report_seen",
    params: Object.freeze(["p_report_id"]),
  }),
});

export const FIX_BUCKET = "fix-images";

/**
 * @typedef {Object} AddBookConflict
 * @property {'Book is already on a shelf.'} error
 * @property {{simania_id: number, shelf_id: string}|null} existing The user-scoped existing copy; null when it could not be located.
 */

/**
 * @typedef {Object} BookCard
 * @property {number} simania_id
 * @property {boolean} english_edition
 * @property {string|null} work_id
 * @property {'pending'|'wikidata'|'nli'|'fuzzy'|'llm'|'not_found'|'hardcover'|'original_title'|'unlinked'} resolve_status
 * @property {string} title
 * @property {string|null} author
 * @property {string|null} translator
 * @property {string|null} publisher
 * @property {string|null} series
 * @property {string|null} category
 * @property {number|null} year
 * @property {number|null} pages
 * @property {string|null} description
 * @property {string|null} cover_url
 * @property {number|null} simania_rating
 * @property {number|null} simania_rating_count
 * @property {string|null} shelf_id
 * @property {string|null} shelf_name
 * @property {'reading'|'read'|'want'|'stopped'|'custom'|null} shelf_kind
 * @property {number|null} position
 * @property {string|null} added_at
 * @property {string|null} finished_at
 * @property {number|null} rating
 */

/**
 * @typedef {Object} GenreBook
 * @property {string} work_id
 * @property {number} hardcover_id
 * @property {number|null} simania_id
 * @property {string} title
 * @property {string|null} author
 * @property {string|null} cover_url
 * @property {boolean} english_only
 * @property {number[]} because
 * @property {string[]} because_titles
 */

/**
 * @typedef {Object} GenreShelf
 * @property {string} genre
 * @property {GenreBook[]} books
 */

/**
 * @typedef {Object} RecommendationCard
 * @property {string} work_id
 * @property {number|null} simania_id
 * @property {string} title
 * @property {string|null} author
 * @property {string|null} cover_url
 * @property {number} score
 * @property {number[]} because
 * @property {string[]} because_titles
 * @property {string[]} shared_tags
 * @property {boolean} dismissed
 * @property {string} generated_at
 * @property {boolean} english_only
 * @property {boolean} can_add
 * @property {{source: 'wikidata'|'nli', title: string, author: string|null, alternate?: string|null}|null} hebrew_hint English-only: Hebrew title for the browser's Simania match
 * @property {string|null} hebrew_author English-only: Hebrew author name for the browser's Simania author search; not stored
 */

