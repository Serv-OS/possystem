// src/lib/foodHall/foodHallPublic.js
// FOOD HALL release 1: is this site an enabled food hall? Fails closed to "not a hall" (null):
// any error, a database without the food hall file, or a hall that is switched off.

export const FOOD_HALL_MODES = ['online', 'qr', 'counter'];

export async function readFoodHall(client, opsLocationId) {
  if (!client || !opsLocationId) return null;
  try {
    const { data, error } = await client.rpc('food_hall_public', { p_location_id: opsLocationId });
    if (error || !data || data.hall !== true) return null;
    const venues = Array.isArray(data.venues) ? data.venues.filter((v) => v && v.location_id) : [];
    return venues.length ? { hallLocationId: data.hall_location_id, venues } : null;
  } catch {
    return null;
  }
}
