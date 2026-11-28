// src/backoffice/sections/msm/msmTabs.js
//
// MULTI SITE MENU (v5.11.75): more tabs for the screen (MultiSiteMenu.jsx shows Menu and Option
// groups first, then these in order; Menu details sits behind its own link). Round 2 names them in
// plain words (design 2, item 13): Review and publish, Scheduled and history, Sites, Price check. Each is { id, label, badge(shared), render(shared) }, where
// `shared` is the screen's state and actions (see MultiSiteMenu.jsx: counted, api, client, menu, live, eff,
// ix, sites, sets, working, rows, staged, ctx, stage, unstage, canEdit, editable, costs, channel,
// setChannel, refreshSets, reload, setWorkingId, setNote, setTab, tabIds, openProduct). A tab with
// id 'publish' also gets the "Publish or schedule" button in the Changes panel.
//
// Plain createElement here (a .js file): the screens themselves are .jsx.

import { createElement as h } from 'react';
import MsmPublish from './MsmPublish';
import MsmTimeline from './MsmTimeline';
import MsmSites from './MsmSites';
import MsmSpread from './MsmSpread';
import MsmCategories from './MsmCategories';
import { publishBadge } from '../../../lib/msm/msmStatus';

export const EXTRA_TABS = [
  // The badge is the button's count (the one counting rule, msmStatus.publishBadge), never the rows held.
  { id: 'publish', label: 'Review and publish', badge: publishBadge, render: (s) => h(MsmPublish, s) },
  { id: 'timeline', label: 'Scheduled and history', badge: (s) => s.sets.filter((x) => x.status === 'scheduled' || x.status === 'running').length, badgeTone: 'blue', render: (s) => h(MsmTimeline, s) },
  // 5.12.132: rename, merge, remove and bring back categories, for every site.
  { id: 'categories', label: 'Categories', render: (s) => h(MsmCategories, s) },
  { id: 'sites', label: 'Sites', render: (s) => h(MsmSites, s) },
  { id: 'spread', label: 'Price check', render: (s) => h(MsmSpread, s) },
];
