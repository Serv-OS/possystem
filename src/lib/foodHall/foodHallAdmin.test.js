import { describe, it, expect } from 'vitest';
import { foodHallDraftCheck, foodHallStatusFrom, createFoodHallAdmin } from './foodHallAdmin.js';

describe('food hall admin card', () => {
  it('blocks the hall as a venue, doubles, and switching on with nothing picked', () => {
    expect(foodHallDraftCheck({ on: false, hallId: 'h', venueIds: ['h'] }).ok).toBe(false);
    expect(foodHallDraftCheck({ on: false, hallId: 'h', venueIds: ['a', 'a'] }).ok).toBe(false);
    expect(foodHallDraftCheck({ on: true, hallId: '', venueIds: ['a'] }).ok).toBe(false);
    expect(foodHallDraftCheck({ on: true, hallId: 'h', venueIds: [] }).ok).toBe(false);
    expect(foodHallDraftCheck({ on: true, hallId: 'h', venueIds: ['a', 'b'] }).ok).toBe(true);
    expect(foodHallDraftCheck({ on: false, hallId: '', venueIds: [] }).ok).toBe(true);
  });
  it('reads the database answer, and says when the database file has not run', () => {
    expect(foodHallStatusFrom({ error: { code: 'PGRST202', message: 'Could not find the function' } }).state).toBe('missing');
    expect(foodHallStatusFrom({ error: { message: 'Only ServOS staff can change this.' } })).toEqual({ state: 'error', words: 'Only ServOS staff can change this.' });
    const s = foodHallStatusFrom({ data: { enabled: true, hall_location_id: 'h', venues: ['a', null], sites: [{ id: 'h', name: 'Hall' }, null] } });
    expect(s).toEqual({ state: 'ready', enabled: true, hallId: 'h', venueIds: ['a'], sites: [{ id: 'h', name: 'Hall' }] });
  });
  it('sends what the database function takes', async () => {
    const calls = [];
    const api = createFoodHallAdmin({ rpc: async (n, a) => { calls.push([n, a]); return { data: { enabled: true }, error: null }; } });
    await api.save('o', { on: true, hallId: 'h', venueIds: ['a'] });
    expect(calls[0]).toEqual(['food_hall_admin_set', { p_org: 'o', p_on: true, p_hall: 'h', p_venues: ['a'] }]);
    const bad = await createFoodHallAdmin({ rpc: async () => { throw new Error('offline'); } }).status('o');
    expect(bad.state).toBe('error');
  });
});
