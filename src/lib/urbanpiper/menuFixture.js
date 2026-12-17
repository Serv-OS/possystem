// src/lib/urbanpiper/menuFixture.js: a made up cafe menu in the shape hubrise-catalog.ts reads from
// the database (menu_categories, menu_items, modifier_groups, the config snapshot's instruction
// groups), used by the UrbanPiper menu tests. Every rule the builder has is reached by one row.

export const CATS = [
  { id: 'cat-drinks', name: 'Hot drinks', sort_order: 0 },
  { id: 'cat-food', name: 'Food', sort_order: 1 },
  { id: 'cat-sandwiches', name: 'Sandwiches', parent_id: 'cat-food', sort_order: 2 },
  { id: 'cat-toasties', name: 'Toasties', parent_id: 'cat-sandwiches', sort_order: 3 }, // two levels down
  { id: 'cat-bar', name: 'Beer', sort_order: 4 },
  { id: 'cat-hidden', name: 'Staff only', is_special: true, sort_order: 5 },
  { id: 'cat-empty', name: 'Nothing here', sort_order: 6 },
];

export const GROUPS = [
  { id: 'grp-milk', name: 'Milk', min: 0, max: 1, selection_type: 'single', options: [
    { id: 'o-oat', name: 'Oat milk', price: 0.4, itemId: 'item-oat-milk' },
    { id: 'o-soy', name: 'Soya milk', price: 0.4 },
  ] },
  { id: 'grp-extras', name: 'Extras', min: 0, max: null, selection_type: 'multiple', options: [
    { id: 'o-shot', name: 'Extra shot', price: 0.5 },
    { id: 'o-syrup', name: 'Syrup', price: 0.45 },
  ] },
  // nesting: Bread > White opens Toast level (one level, nested) > Dark opens Butter (two levels, flattened)
  { id: 'grp-bread', name: 'Bread', min: 1, max: 1, selection_type: 'single', options: [
    { id: 'o-white', name: 'White', price: 0, subGroupId: 'grp-toast' },
    { id: 'o-brown', name: 'Brown', price: 0 },
  ] },
  { id: 'grp-toast', name: 'Toast level', min: 1, max: 1, selection_type: 'single', options: [
    { id: 'o-light', name: 'Light', price: 0 },
    { id: 'o-dark', name: 'Dark', price: 0, subGroupId: 'grp-butter' },
  ] },
  { id: 'grp-butter', name: 'Butter', min: 0, max: 1, selection_type: 'single', options: [
    { id: 'o-butter', name: 'Salted butter', price: 0, subGroupId: 'grp-toast' }, // a loop back up
  ] },
  // a sauce option priced differently from the same product in another group
  { id: 'grp-sauce', name: 'Sauce', min: 0, max: 2, selection_type: 'multiple', options: [
    { id: 'o-brown-sauce', name: 'Brown sauce', price: 0, itemId: 'item-brown-sauce' },
    { id: 'o-ketchup', name: 'Ketchup', price: 0 },
  ] },
  { id: 'grp-sauce-paid', name: 'Dips', min: 4, max: null, selection_type: 'multiple', options: [
    { id: 'o-brown-sauce-dip', name: 'Brown sauce', price: 0.3, itemId: 'item-brown-sauce' },
    { id: 'o-dup1', name: 'Mayo', price: 0.3 },
    { id: 'o-dup2', name: 'mayo', price: 0.3 },
  ] },
];

export const INSTRUCTIONS = [
  { id: 'instr-egg', name: 'Egg', options: ['Runny', 'Hard'] },
];

const p = (n) => ({ base: n, delivery: n });

export const ITEMS = [
  { id: 'item-flat-white', name: 'Flat White', cat: 'cat-drinks', pricing: p(3.3), description: 'Double shot, steamed milk',
    assigned_modifier_groups: [{ groupId: 'grp-milk' }, { groupId: 'grp-extras' }], allergens: ['Milk'], kcal: 110, serves: 1, image: 'https://example.com/fw.jpg' },
  { id: 'item-latte', name: 'Latte', cat: 'cat-drinks', type: 'variants', pricing: p(0), assigned_modifier_groups: [{ groupId: 'grp-milk' }], kcal: 150, serves: 1 },
  { id: 'item-latte-reg', name: 'Regular', parent_id: 'item-latte', pricing: p(3.1) },
  { id: 'item-latte-lg', name: 'Large', parent_id: 'item-latte', pricing: p(3.6) },
  { id: 'item-bacon-roll', name: 'Bacon roll', cat: 'cat-toasties', pricing: p(4.5), kcal: 420, serves: 1,
    assigned_modifier_groups: [{ groupId: 'grp-bread' }, { groupId: 'grp-sauce' }, { groupId: 'grp-sauce-paid' }],
    assigned_instruction_groups: [{ groupId: 'instr-egg', min: 1 }], allergens: ['Gluten', 'Mustard', 'Unknown thing'] },
  { id: 'item-oat-milk', name: 'Oat milk', cat: 'cat-drinks', sold_alone: false, pricing: p(0.4) },
  { id: 'item-brown-sauce', name: 'Brown sauce', cat: 'cat-food', sold_alone: false, pricing: p(0) },
  { id: 'item-free-water', name: 'Tap water', cat: 'cat-drinks', pricing: p(0) },                        // zero price, no sizes
  { id: 'item-beer', name: 'Pale ale', cat: 'cat-bar', pricing: p(5), kcal: 200, serves: 1 },
  { id: 'item-x', name: 'X', cat: 'cat-food', pricing: p(2) },                                          // title too short
  { id: 'item-promo', name: 'Deliveroo special', cat: 'cat-food', pricing: p(6) },                         // names a platform
  { id: 'item-archived', name: 'Old muffin', cat: 'cat-food', pricing: p(2), archived: true },
  { id: 'item-no-delivery', name: 'Table only cake', cat: 'cat-food', pricing: p(3), visibility: { onlineDelivery: false } },
  { id: 'item-not-sold-delivery', name: 'Hot soup', cat: 'cat-food', pricing: p(3), visibility: { notSoldAs: ['delivery'] } },
  { id: 'item-combo', name: 'Meal deal', cat: 'cat-food', type: 'combo', combo: { v: 1, steps: [{ name: 'Main' }] }, pricing: p(7) },
  { id: 'item-no-uber', name: 'Toastie', cat: 'cat-toasties', pricing: p(5), visibility: { notOnPlatforms: ['ubereats'] } },
  { id: 'item-parent-cat', name: 'Crisps', cat: 'cat-food', pricing: p(1.2) },                             // sits in a parent category
];

export const menuInput = (over = {}) => ({
  categories: CATS, items: ITEMS, modifierGroups: GROUPS, instructionGroups: INSTRUCTIONS,
  publishIds: null, itemMenuId: {}, channel: 'delivery', ...over,
});
