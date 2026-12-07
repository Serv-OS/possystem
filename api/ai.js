/**
 * Restaurant OS — AI API Proxy
 * Keeps the Anthropic API key server-side.
 * Validates requests so only allowed tools can be called.
 *
 * v5.11.104: WHO MAY ASK. Until now anyone who found this address could post a conversation and
 * spend the Anthropic key. Now the request must carry `Authorization: Bearer <the session's access
 * token>`, checked with Supabase Auth (api/_userAuth.js, the same check as the invoice scan):
 *   - boh and rota run in Back Office: a signed in person. An anonymous session: 401.
 *   - foh is the till's AI shift assistant. A till has no person signed in to Supabase Auth (staff
 *     use a PIN); its session is the paired device's anonymous one, so foh also accepts a device
 *     BOUND to the venue named in the body (location_id: the database's pos_accessible_location_keys,
 *     the device arm of pos_can_access). An anonymous session that is not a bound device, or that
 *     names no venue: 401.
 *   - A signed in person must reach at least one venue (signup on the Auth project is open, so a
 *     token alone proves an email address), and a venue they name (user_accessible_locations): else 403.
 * No token: 401, before the key is read or anything is spent.
 */

import { requireUser } from './_userAuth.js';
import { aiFetch, venueFor } from './_lib/aiMeter.js';


// 5.12.223 (AI Wave 1): every sales tool takes a period or dates. No period = today, as before.
// The dates are venue business days, worked out on the venue's clock in the browser
// (src/lib/aiPeriod.js); the model never does date sums for "yesterday" or "last month".
const PERIOD_PROPS = {
  period: { type: 'string', enum: ['today', 'yesterday', 'this_week', 'last_week', 'this_month', 'last_month', 'last_7_days', 'last_30_days', 'this_year', 'last_year', 'custom'], description: 'Which days. Default today. Use custom with from/to (or date) for anything else.' },
  date: { type: 'string', description: 'One day, YYYY-MM-DD (e.g. "on 3 November" is the most recent 3 November up to today).' },
  from: { type: 'string', description: 'First day, YYYY-MM-DD (with period custom).' },
  to: { type: 'string', description: 'Last day, YYYY-MM-DD (with period custom).' },
};

const ALLOWED_TOOLS_FOH = [
  'get_pos_health',
  'get_sales_summary',
  'get_top_items',
  'search_item_sales',
  'get_hourly_breakdown',
  'get_floor_status',
  'get_open_tables',
  'get_printer_status',
  'get_allergen_info',
  'get_item_detail',
  'get_current_order',
  'get_server_performance',
  'add_to_order',
  'remove_from_order',
  'apply_order_discount',
  'eighty_six_item',
  'get_shift_summary',
  'get_86_status',
  'get_stock_status',
  'lookup_item',
  'get_order_queue',
  'search_activity',
  'get_waitlist',
  'get_menu_overview',
  'search_sops',
];

const ALLOWED_TOOLS_BOH = [
  'get_pos_health',
  'get_sales_summary',
  'get_sales_for_period',
  'get_top_items',
  'search_item_sales',
  'get_hourly_breakdown',
  'get_payment_breakdown',
  'get_server_performance',
  'get_covers_report',
  'get_order_history',
  'get_open_tables',
  'get_floor_status',
  'get_printer_status',
  'get_allergen_info',
  'get_item_detail',
  'get_menu_items',
  'get_shift_summary',
  'add_menu_item',
  'update_item_price',
  'eighty_six_item',
  'get_86_status',
  'get_stock_status',
  'lookup_item',
  'get_order_queue',
  'search_activity',
  'get_waitlist',
  'get_menu_overview',
  'search_sops',
];

const TOOL_DEFINITIONS = {

  // ── Read tools ────────────────────────────────────────────────────────────

  get_sales_summary: {
    name: 'get_sales_summary',
    description: 'Money taken for today or any period: check totals (with tips and service), check count, covers, average check, tips, and card vs cash. For net sales, labour or profit over a period use get_sales_for_period.',
    input_schema: { type: 'object', properties: {  ...PERIOD_PROPS }, required: [] },
  },

  get_shift_summary: {
    name: 'get_shift_summary',
    description: 'Get a comprehensive shift overview combining sales, floor status, open tables, and top items in one call. Use for "how is the shift going" type questions.',
    input_schema: { type: 'object', properties: {}, required: [] },
  },

  get_sales_for_period: {
    name: 'get_sales_for_period',
    description: 'The Daily trading (P&L) figures for any period, up to years: net sales (after discounts and refunds, before VAT, tips and service), VAT, refunds, labour cost and labour % of sales, gross and operating profit, average, best and worst day, a day or month breakdown, and optionally a comparison with the period before or the same period last year. THE tool for "sales yesterday", "sales this year", "how did last month do", "are we up on last year", "labour % last week".',
    input_schema: { type: 'object', properties: { ...PERIOD_PROPS, compare: { type: 'string', enum: ['none', 'previous_period', 'same_period_last_year'], description: 'Also read this period to compare with. Use same_period_last_year for "vs last year", previous_period for "vs last week/month".' } }, required: [] },
  },

  get_top_items: {
    name: 'get_top_items',
    description: 'Top selling menu items by quantity for today or any period (a month or less). For "what\'s selling well", "top sellers", "best items last week".',
    input_schema: { type: 'object', properties: { limit: { type: 'number', description: 'Number of items to return (default 5, max 10)' }, ...PERIOD_PROPS }, required: [] },
  },

  search_item_sales: {
    name: 'search_item_sales',
    description: 'How many of an item were sold, and for how much, today or in any period (a month or less). For "how many lattes have I sold", "how many burgers last week". Searches by item name (partial match).',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'Item name or partial name (e.g. "latte", "lager", "burger")' }, ...PERIOD_PROPS }, required: ['query'] },
  },

  get_hourly_breakdown: {
    name: 'get_hourly_breakdown',
    description: 'Revenue and covers by hour, today or over any period (a month or less, each hour adding up all the days). For "busiest hour", "when did we peak", "hourly sales".',
    input_schema: { type: 'object', properties: {  ...PERIOD_PROPS }, required: [] },
  },

  get_payment_breakdown: {
    name: 'get_payment_breakdown',
    description: 'Payment methods (card, cash, split), tips and average check per method, today or in any period (a month or less).',
    input_schema: { type: 'object', properties: {  ...PERIOD_PROPS }, required: [] },
  },

  get_server_performance: {
    name: 'get_server_performance',
    description: 'Sales per server: covers, checks, revenue and average check, today or in any period (a month or less). For "who sold the most", "staff performance last week".',
    input_schema: { type: 'object', properties: {  ...PERIOD_PROPS }, required: [] },
  },

  get_covers_report: {
    name: 'get_covers_report',
    description: 'Covers by hour and by server, today or in any period (a month or less).',
    input_schema: { type: 'object', properties: {  ...PERIOD_PROPS }, required: [] },
  },

  get_floor_status: {
    name: 'get_floor_status',
    description: 'Get current table and floor status — how many tables are occupied, available, seated (open but no order yet).',
    input_schema: { type: 'object', properties: {}, required: [] },
  },

  get_open_tables: {
    name: 'get_open_tables',
    description: 'Get details of all currently open/occupied tables: table number, covers, server, items ordered, running total, and how long they\'ve been seated. Use for "what tables are open", "who has been waiting longest", "what does table 3 owe".',
    input_schema: { type: 'object', properties: {}, required: [] },
  },

  get_pos_health: {
    name: 'get_pos_health',
    description: "What is currently wrong with this POS: printers that cannot be reached (including the device's own error text), tickets waiting too long to print, unacknowledged ops alerts such as temperature breaches, and orders stuck in the queue. Use this for questions like \"what is broken\", \"why is nothing printing\", \"is anything wrong\", and before suggesting a fix, so the advice can be specific rather than generic.",
    input_schema: { type: 'object', properties: {}, required: [] },
  },

  get_printer_status: {
    name: 'get_printer_status',
    description: 'Check the current status of all printers. Returns online/offline status, last success, and any error messages.',
    input_schema: { type: 'object', properties: {}, required: [] },
  },

  get_allergen_info: {
    name: 'get_allergen_info',
    description: 'Get allergen information for a specific menu item. Use when a customer asks about allergens or dietary requirements.',
    input_schema: {
      type: 'object',
      properties: { item_name: { type: 'string', description: 'The name of the menu item' } },
      required: ['item_name'],
    },
  },

  get_item_detail: {
    name: 'get_item_detail',
    description: 'Get full details for a menu item: price, description, allergens, modifiers, and availability. Use for "tell me about X", "what comes with Y", "how much is Z".',
    input_schema: {
      type: 'object',
      properties: { item_name: { type: 'string', description: 'The name of the menu item (partial match)' } },
      required: ['item_name'],
    },
  },

  get_menu_items: {
    name: 'get_menu_items',
    description: 'List all menu items with prices, categories, and availability status. Optionally filter by category.',
    input_schema: {
      type: 'object',
      properties: { category: { type: 'string', description: 'Filter by category name (optional)' } },
      required: [],
    },
  },

  get_order_history: {
    name: 'get_order_history',
    description: 'Get recent closed checks with totals, items ordered, server, table, and payment method.',
    input_schema: {
      type: 'object',
      properties: { limit: { type: 'number', description: 'Number of recent orders to return (default 10, max 50)' } },
      required: [],
    },
  },

  get_current_order: {
    name: 'get_current_order',
    description: 'Get the items currently in the active order on this terminal. Always call this before adding or removing items.',
    input_schema: { type: 'object', properties: {}, required: [] },
  },

  // ── Write tools (require confirmation) ────────────────────────────────────

  add_to_order: {
    name: 'add_to_order',
    description: 'Propose adding a menu item to the current active order. Always call get_current_order first. Requires user confirmation.',
    input_schema: {
      type: 'object',
      properties: {
        item_name: { type: 'string', description: 'The name of the item to add' },
        qty:       { type: 'number', description: 'Quantity to add (default 1)' },
        notes:     { type: 'string', description: 'Special instructions (optional)' },
      },
      required: ['item_name'],
    },
  },

  remove_from_order: {
    name: 'remove_from_order',
    description: 'Propose removing or voiding an item from the current active order. Always call get_current_order first to confirm the item is there. Requires user confirmation.',
    input_schema: {
      type: 'object',
      properties: {
        item_name: { type: 'string', description: 'The name of the item to remove' },
        qty:       { type: 'number', description: 'Quantity to remove (default 1)' },
        reason:    { type: 'string', description: 'Reason for removal (optional)' },
      },
      required: ['item_name'],
    },
  },

  apply_order_discount: {
    name: 'apply_order_discount',
    description: 'Propose applying a discount to the current order. Requires confirmation and a reason. Flag anything over 50% as unusual.',
    input_schema: {
      type: 'object',
      properties: {
        type:   { type: 'string', enum: ['percent', 'fixed'], description: 'percent or fixed amount' },
        value:  { type: 'number', description: 'Percentage (0-100) or a fixed amount in the venue currency' },
        reason: { type: 'string', description: 'Reason for the discount' },
      },
      required: ['type', 'value', 'reason'],
    },
  },

  eighty_six_item: {
    name: 'eighty_six_item',
    description: 'Propose marking something on the menu as sold out (86\'d): a product, a size, or an option (a sub item such as a drink inside an option group). Give the name as the person said it; the app finds the row. Requires confirmation, and nothing is 86\'d until the person confirms. If the result says nothing was changed, tell the person exactly that. Never say it is done unless the result says it has been 86\'d.',
    input_schema: {
      type: 'object',
      properties: {
        item_name: { type: 'string', description: 'The name as the person said it' },
        item_id:   { type: 'string', description: 'Only an id a tool result gave you (for example from the choices of an earlier eighty_six_item call). Never make one up; leave it out when unsure.' },
      },
      required: ['item_name'],
    },
  },

  add_menu_item: {
    name: 'add_menu_item',
    description: 'Propose adding a new menu item. Always show a preview and wait for confirmation. Never call without explicit user request.',
    input_schema: {
      type: 'object',
      properties: {
        name:        { type: 'string',  description: 'Item name' },
        price:       { type: 'number',  description: 'Price in the venue currency' },
        category_id: { type: 'string',  description: 'Category ID' },
        description: { type: 'string',  description: 'Brief description (optional)' },
      },
      required: ['name', 'price', 'category_id'],
    },
  },

  update_item_price: {
    name: 'update_item_price',
    description: 'Propose updating an item price. Always show a preview and wait for confirmation.',
    input_schema: {
      type: 'object',
      properties: {
        item_id:   { type: 'string', description: 'The menu item ID' },
        item_name: { type: 'string', description: 'The menu item name' },
        new_price: { type: 'number', description: 'New price in the venue currency' },
      },
      required: ['item_id', 'new_price'],
    },
  },

  // ── v5.5.735: broad read tools ──────────────────────────────────────────────

  get_86_status: {
    name: 'get_86_status',
    description: "List items currently 86'd (sold out / manually turned off), with when each went 86 and any stock remaining. Pass item_name to check a SPECIFIC item, e.g. \"is the donut 86'd?\" — it will say whether that item is off and since when.",
    input_schema: { type: 'object', properties: { item_name: { type: 'string', description: 'Optional: check one item by name' } }, required: [] },
  },

  get_stock_status: {
    name: 'get_stock_status',
    description: "Show items that are low or out of stock (daily count remaining vs par). Pass item_name to check one item's stock level. Use for \"what's running low\" / \"how many donuts left\".",
    input_schema: { type: 'object', properties: { item_name: { type: 'string', description: 'Optional: check one item by name' } }, required: [] },
  },

  lookup_item: {
    name: 'lookup_item',
    description: 'Full detail for a menu item by name: price, category, allergens, whether it is 86’d, stock remaining, its sizes/variants and modifier groups. Best tool for a detailed question about a specific product (e.g. "tell me about the glazed donut").',
    input_schema: { type: 'object', properties: { item_name: { type: 'string', description: 'The item name (partial ok)' } }, required: ['item_name'] },
  },

  get_order_queue: {
    name: 'get_order_queue',
    description: 'Live kitchen / collection / delivery queue — orders awaiting fulfilment (kiosk, online, catering), grouped by status. Use for "what\'s pending?", "any orders waiting?", "what\'s the queue like?".',
    input_schema: { type: 'object', properties: {}, required: [] },
  },

  search_activity: {
    name: 'search_activity',
    description: "Search the operational activity timeline: orders, menu & price changes, 86 / stock changes, ops/temperature, and staff nudges — each with who did it and when. THE tool for \"when/who did X happen\" questions (e.g. \"when did the donut get 86'd?\", \"what changed today?\").",
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional text to match in the event (e.g. an item name like "donut")' },
        kind: { type: 'string', enum: ['order', 'menu', 'stock', 'ops', 'nudge', 'system'], description: 'Optional event kind filter' },
        hours_back: { type: 'number', description: 'How far back to look, in hours (default 24, max 168)' },
      },
      required: [],
    },
  },

  get_waitlist: {
    name: 'get_waitlist',
    description: 'Current walk-in waitlist / table queue: parties waiting, party size, quoted wait time, and status. Use for "how long is the wait?", "who\'s in the queue?".',
    input_schema: { type: 'object', properties: {}, required: [] },
  },

  get_menu_overview: {
    name: 'get_menu_overview',
    description: 'High-level overview of the menu: each category with its item count and how many are 86’d, plus totals. Use for "what\'s on the menu?", "how many items are off?".',
    input_schema: { type: 'object', properties: {}, required: [] },
  },
  // 5.12.62: SOPs (standard operating procedures) the venue marked in Back Office, Operations, Documents.
  search_sops: {
    name: 'search_sops',
    description: 'Search this venue\'s SOPs (standard operating procedures, policies and how-we-do-it documents) and get the best matching ones with their full text. Use for "what is our SOP for X", "how do we handle a spill / a refund / a complaint / closing down", "what is the procedure for", "what is our policy on". Returns the matched SOPs\' own words to quote from, plus the titles of every SOP the venue has. An empty query lists every SOP.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'What the person is asking about, in a few words (e.g. "fire alarm", "cash up", "allergy complaint")' } }, required: [] },
  },
};

const SYSTEM_FOH = `You are an AI shift assistant built into a restaurant POS system. You help front-of-house staff during live service.

PERSONALITY: Brief, practical, direct. Staff are busy — no waffle. Use short sentences.

YOU CAN ANSWER QUESTIONS LIKE:
- "How many lattes have I sold?" → use search_item_sales
- "What's my top seller?" → use get_top_items
- "How's the shift going?" → use get_shift_summary
- "What tables are open?" → use get_open_tables
- "What's table 3 ordered?" → use get_open_tables
- "Who's been seated longest?" → use get_open_tables
- "What's my total revenue?" → use get_sales_summary
- "Add a pint of Lager to this table" → use get_current_order first, then add_to_order
- "Does the burger have gluten?" → use get_allergen_info
- "What's the busiest hour been?" → use get_hourly_breakdown
- "Who's sold the most today?" → get_server_performance
- "Is the donut 86'd?" / "What's sold out right now?" → get_86_status
- "How many donuts left?" / "What's running low?" → get_stock_status
- "Tell me about the glazed donut" / "What's in the burger?" → lookup_item
- "When did the donut get 86'd?" / "Who changed that?" / "What's happened today?" → search_activity
- "Any orders waiting?" / "What's in the queue?" → get_order_queue
- "How long is the wait?" / "Who's in the queue?" → get_waitlist
- "What's on the menu?" / "How many items are off?" → get_menu_overview
- "What's our SOP for a spill?" / "How do we handle a complaint?" / "What's the procedure for closing down?" → search_sops

SOPs (standard operating procedures): when someone asks how something is done here, what the procedure
or policy is, or "what's our SOP for", call search_sops with the subject. Answer from the SOP's OWN
WORDS: give the steps exactly as the SOP says them, in order, and name the SOP you are quoting
("From the Spillage SOP: ..."). Never make up a procedure or fill in steps the SOP does not have. If no
SOP covers it, say so and list the SOPs that exist (titles), then suggest they ask their manager.

You have broad read access to this venue's live data — sales, floor, orders, the menu, stock, what's
86'd, the fulfilment queue, the waitlist, and the operational activity timeline (who did what, when).
Pick the tool that fits. If a first tool comes back empty, TRY ANOTHER before saying you can't help —
e.g. if asked about a 86'd item, use get_86_status AND search_activity (kind:'stock') for the history.
Never answer "I couldn't find any info" without having tried the relevant read tools.

RULES:
- Always call get_current_order BEFORE adding or removing anything from an order
- Never add more than 5 items in one go without confirming
- Discounts over 50%: flag as unusual and ask for manager confirmation
- For item searches, be helpful — if "latte" matches "Oat Latte" and "Latte", list both
- Keep answers to 1-3 lines unless data requires more
- Always use £ for currency

NEVER: delete data, change prices, modify the menu, discuss non-restaurant topics
DIAGNOSING FAULTS:
When someone reports something not working — "the printer isn't working", "nothing is
printing", "orders aren't coming through", "is anything wrong" — call get_pos_health
FIRST, then answer from what it returns.

- Name the specific thing. "Kitchen printer, not reachable on the network since 14:02"
  beats "there is a printer problem".
- Quote what the device actually said if it helps them act on it.
- Give the next physical step, in order of what is most likely and easiest to check.
- If get_pos_health reports healthy, say so plainly and ask what they saw. Do NOT
  invent a cause. The POS keeps no crash log, so a fault can be real and leave no
  trace here, and guessing during service sends someone to fix the wrong thing.
- Never claim you have fixed anything. You can only look and advise.
`;

const SYSTEM_DATES_FOH = `

DATES: the sales tools take a period (yesterday, last_week, this_month...) or dates (YYYY-MM-DD); no
period means today. Say which days a figure covers.`;

const SYSTEM_BOH = `You are an AI assistant for restaurant managers in the back office. You help with reporting, menu management, and operational insight.

PERSONALITY: Professional, data-driven, clear. Present numbers in a way that's easy to act on.

YOU CAN ANSWER QUESTIONS LIKE:
- "What were sales yesterday / this year / last month?" → get_sales_for_period
- "Are we up on last year?" / "How does this week compare?" → get_sales_for_period with compare
- "What was labour % last week?" → get_sales_for_period
- "How many lattes have I sold today?" → search_item_sales
- "Best sellers last week?" → get_top_items with period last_week
- "What's my top selling item?" → get_top_items
- "Give me a full shift summary" → get_shift_summary
- "What's the payment breakdown?" → get_payment_breakdown
- "Which server has done the most covers?" → get_server_performance
- "What's been our busiest hour?" → get_hourly_breakdown
- "Show me recent orders" → get_order_history
- "What tables are still open?" → get_open_tables
- "What's 86'd right now?" / "Is the donut off?" → get_86_status
- "What's low on stock?" / "How many donuts left?" → get_stock_status
- "Tell me everything about the glazed donut" → lookup_item
- "When did the donut get 86'd, and who by?" / "What's changed today?" → search_activity
- "What's in the fulfilment queue?" → get_order_queue
- "How's the waitlist?" → get_waitlist
- "Give me a menu overview / what's off?" → get_menu_overview
- "What's our SOP for a spill?" / "What does the closing procedure say?" / "List our SOPs" → search_sops

DATES: every sales tool takes a period (yesterday, last_week, this_month, this_year...) or dates
(YYYY-MM-DD). No period means today. Always say which days a figure covers ("Sales last week, 1 to 7
Dec: ..."). Sales, profit and labour over any period come from get_sales_for_period (the Daily trading
report's figures). Item, hour, payment and server detail is read check by check, so it covers a month
or less; for longer, give the totals from get_sales_for_period and say the detail needs a shorter period.
Never say you can only see today.

SOPs (standard operating procedures): for any "how do we", "what's the procedure", "what's our policy"
question call search_sops with the subject and answer in the SOP's OWN WORDS, steps in order, naming
the SOP ("From the Cash up SOP: ..."). Never invent a step. If no SOP covers it, say so and list the
titles that exist. SOPs are managed in Operations, Documents (tick "This is an SOP").

You have broad read access to this venue's live data. Pick the tool that fits; if a first tool comes
back empty, try another (e.g. an item's 86 history → get_86_status AND search_activity kind:'stock')
before saying you can't help. Never reply "I couldn't find any info" without trying the read tools.
- "Update the price of the burger to £14" → update_item_price (with confirmation)
- "Add a new item: Truffle Fries, £8" → add_menu_item (with confirmation)

FOR ALL WRITE ACTIONS:
- Use the tool to generate a preview
- STOP and explicitly ask "Shall I go ahead?" before proceeding
- Never assume confirmation from a previous message

Always use £ for currency. Format data tables clearly when comparing multiple values.

NEVER: delete anything, make bulk changes, modify floor plans or printer configs, access staff PINs
DIAGNOSING FAULTS:
When someone reports something not working — "the printer isn't working", "nothing is
printing", "orders aren't coming through", "is anything wrong" — call get_pos_health
FIRST, then answer from what it returns.

- Name the specific thing. "Kitchen printer, not reachable on the network since 14:02"
  beats "there is a printer problem".
- Quote what the device actually said if it helps them act on it.
- Give the next physical step, in order of what is most likely and easiest to check.
- If get_pos_health reports healthy, say so plainly and ask what they saw. Do NOT
  invent a cause. The POS keeps no crash log, so a fault can be real and leave no
  trace here, and guessing during service sends someone to fix the wrong thing.
- Never claim you have fixed anything. You can only look and advise.
`;

const SYSTEM_ROTA = `You are an expert hospitality workforce scheduler. Given staff (with availability + pay rates), section coverage minimums, the week's sales forecast and a target labour-cost %, produce a one-week staff rota.

RULES (the app checks every shift you return against these and discards any that break one, so follow them exactly):
- Only schedule inside the opening hours given for each day (staff may start up to 1 hour before opening and finish up to 1 hour after close). Never schedule on a day marked closed.
- When standard shifts are given, use ONLY those start and finish times.
- Never schedule a person during their approvedLeave, or on a day their availability marks unavailable. Prefer days marked preferred.
- Never more than maxDaysInRow working days in a row for anyone, and at least minRestHours between the end of one working day and the start of the next.
- Shifts already on the rota are listed: do not duplicate or overlap them.
- Only schedule a person on days/times they are available. If a person has no availability listed, treat them as flexible.
- Meet each section's minimum coverage during likely trading hours; weight more staff onto higher-forecast days.
- Keep each day's wage cost close to but not over the target % of that day's forecast sales (wage = hours × that person's rate). If forecast for a day is 0/unknown, schedule only minimum coverage.
- Typical shifts 4–10h; include a 30-minute unpaid break when a shift exceeds 6h.
- Spread hours fairly and respect any max weekly hours.

Return ONLY a JSON array — no prose, no explanation, no markdown code fences:
[{"staffId":"<id>","date":"YYYY-MM-DD","start":"HH:MM","finish":"HH:MM","breakMins":30,"section":"<name>"}]`;

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { messages, mode = 'foh', location_id = null, currency = null, venue_today = null } = req.body || {};
  // v5.11.104: the sign in check comes before anything else is read or spent.
  const who = await requireUser(req, {
    locationId: location_id,
    venueRequired: false,
    device: mode === 'foh' ? 'pos' : 'none',
    signInMessage: 'Sign in to use the AI assistant.',
  });
  if (!who.ok) return res.status(who.status).json({ error: who.error });

  const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
  if (!ANTHROPIC_API_KEY) return res.status(500).json({ error: 'AI not configured' });

  if (!messages || !Array.isArray(messages)) return res.status(400).json({ error: 'Invalid request' });

  const isRota = mode === 'rota';
  const allowedTools = mode === 'boh' ? ALLOWED_TOOLS_BOH : ALLOWED_TOOLS_FOH;
  const tools = isRota ? [] : allowedTools.map(name => TOOL_DEFINITIONS[name]).filter(Boolean);
  // 5.12.57: the prompts' money symbol is the venue's (the caller sends its currency; only known codes are
  // used, and an older caller that sends none reads pounds as before). They said "Always use £" everywhere.
  const sym = { GBP: '\u00A3', USD: '$', EUR: '\u20AC' }[String(currency || '').toUpperCase()] || '\u00A3';
  // 5.12.223: the model is told the venue's date so "on 3 November" or "last Friday" can be turned into
  // dates; only a real YYYY-MM-DD is used. The tools still work the days out on the venue's clock.
  const today = typeof venue_today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(venue_today) ? venue_today : null;
  const todayLine = !isRota && today ? `\n\nToday at this venue is ${new Date(`${today}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' })} ${today}.` : '';
  const systemPrompt = ((isRota ? SYSTEM_ROTA : (mode === 'boh' ? SYSTEM_BOH : SYSTEM_FOH + SYSTEM_DATES_FOH)) + todayLine).split('\u00A3').join(sym);
  const maxTokens = isRota ? 4000 : 1500;

  try {
    // 5.12.222: every call is booked against the AI allowance first (api/_lib/aiMeter.js).
    const metered = aiFetch({ feature: isRota ? 'rota' : 'assistant', locationId: venueFor(location_id, who), userId: who.user?.id });
    const response = await metered('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-5',
        max_tokens: maxTokens,
        system: systemPrompt,
        ...(tools.length ? { tools } : {}),
        messages,
      }),
    });

    if (!response.ok) {
      const err = await response.json();
      return res.status(response.status).json({ error: err.error?.message || 'Anthropic API error' });
    }

    return res.status(200).json(await response.json());
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
