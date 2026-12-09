// src/backoffice/kit/svLook.js
//
// v5.12.247: the "new look" switch for shared pieces. The Multi site menu and stock pieces
// (msmUi, stockUi) are used by many pages. A page in the new look wraps itself in
// <SvLookProvider>, and those pieces then draw at the design language sizes (17 px text,
// 48 px buttons, no capitals). Every page without the provider looks exactly as before.

import { createContext, createElement, useContext } from 'react';

const SvLookContext = createContext(false);
// v5.12.249: the section name shown above each page title ("Inventory", "Produce").
const SvWhereContext = createContext('Inventory');

export function SvLookProvider({ where = 'Inventory', children }) {
  return createElement(SvLookContext.Provider, { value: true }, createElement(SvWhereContext.Provider, { value: where }, children));
}

export function useSvLook() {
  return useContext(SvLookContext);
}

export function useSvWhere() {
  return useContext(SvWhereContext);
}
