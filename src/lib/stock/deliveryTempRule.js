/**
 * stock/deliveryTempRule.js: the one goods in temperature rule (F and 45 F at a US venue, C and 8 C
 * everywhere else). The body lives in supabase/functions/_shared/deliveryTempRule.js so the Back Office
 * receive panel, the Manager app phone and the server behind the phone (manager-approve) run ONE copy
 * (the same pattern as purchasingRules.js).
 */
export * from '../../../supabase/functions/_shared/deliveryTempRule.js';
