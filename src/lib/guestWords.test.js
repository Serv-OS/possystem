// THE RELEASE CHECK for UK and US words (5.12.310; Peter, 16 Dec 2026: "yes to the words").
// A word only the UK uses must not be typed straight into text a guest reads: mark it
// venueText('Order for [[collection]]', venue) or use venueWord('Collection', venue), and a US venue
// reads its own word. The list is supabase/functions/_shared/venueWords.js.
//
// CHECKED grows with each release of this work (2: Workforce and the staff apps, 3: POS, kitchen and
// Back Office order words, 4: the rest of Back Office). Add the folder there; do not add a second check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { ukWordsIn, ukFormatsIn, markedOutside } from './ukWordScan.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

const CHECKED = [
  // 5.12.310, release 1: what a guest sees, on a screen, on paper, or in a text or an email
  'src/surfaces/online', 'src/surfaces/kiosk', 'src/surfaces/qr', 'src/surfaces/customer', 'src/surfaces/gift',
  'src/surfaces/catering', 'src/surfaces/orderScreen', 'src/surfaces/menu', 'src/surfaces/menuboard',
  'src/surfaces/website/blocks/components', 'src/surfaces/website/ssr', 'src/surfaces/website/hours.js',
  'src/surfaces/website/WebsiteSurface.jsx', 'src/surfaces/waitlist/WaitlistJoinSurface.jsx',
  'src/surfaces/KioskApp.jsx', 'src/surfaces/KioskProductModal.jsx', 'src/surfaces/KioskSurface.jsx',
  'src/surfaces/ReviewSurface.jsx', 'src/surfaces/WifiSurface.jsx', 'src/surfaces/GroupOrderSurface.jsx',
  'src/surfaces/CustomerDisplaySurface.jsx', 'src/surfaces/CustomerBoot.jsx', 'src/surfaces/MenuBoardSurface.jsx',
  'src/components/SmsConsentNote.jsx', 'src/components/ReceiptModal.jsx', 'src/lib/online', 'src/lib/orderScreen',
  'src/lib/waitlist/messages.js', 'src/lib/counterOrder.js', 'src/lib/collectionLabel.js',
  'src/lib/customerRates.js', 'src/lib/kioskVat.js', 'src/lib/kioskNotify.js', 'src/lib/receiptTax.js',
  'src/lib/receiptLines.js', 'src/lib/sendReceipt.js', 'src/lib/printer.js', 'src/lib/printDoc.js',
  'src/lib/openingHours.js', 'src/lib/publicOrder.js', 'src/lib/cardReceipt.js', 'src/lib/loyaltyMultiRedeem.js',
  'supabase/functions/_shared/message-types.ts', 'supabase/functions/_shared/template-resolver.ts',
  'supabase/functions/_shared/bookingGuest.js', 'supabase/functions/_shared/bookingOptimiser.js',
  'supabase/functions/_shared/bookingHost.js', 'supabase/functions/_shared/counterCollect.js',
  'supabase/functions/_shared/collection-label.ts', 'supabase/functions/_shared/marketingDeliver.ts',
  'supabase/functions/send-welcome', 'supabase/functions/send-receipt', 'supabase/functions/order-notify',
  'supabase/functions/booking-widget', 'supabase/functions/booking-reminders', 'supabase/functions/booking-host',
  'supabase/functions/gift-fulfill', 'supabase/functions/gift-resend', 'supabase/functions/review-request',
  'supabase/functions/review-submit', 'supabase/functions/waitlist-sms-inbound', 'supabase/functions/customer-app',
  'supabase/functions/loyalty-otp', 'supabase/functions/wallet-pass', 'supabase/functions/promo-redeem',
  'supabase/functions/form-submit', 'supabase/functions/wifi-capture', 'supabase/functions/marketing-admin',
  'supabase/functions/marketing-campaigns', 'supabase/functions/marketing-compliance',
  'supabase/functions/marketing-domains', 'supabase/functions/marketing-forms',
  'supabase/functions/marketing-preferences', 'supabase/functions/marketing-report',
  'supabase/functions/marketing-run', 'supabase/functions/marketing-segments', 'supabase/functions/marketing-send',
  'supabase/functions/marketing-webhook', 'supabase/functions/marketing-workflows',
  // 5.12.311, release 2: what staff and managers see about work, on a screen, in a text, an email or from the AI
  'src/backoffice/sections/workforce', 'src/backoffice/sections/Workforce.jsx',
  'src/backoffice/sections/AiManager.jsx', 'src/backoffice/sections/AIAssistantSection.jsx',
  'src/backoffice/sections/AiImpactPanel.jsx',
  'src/backoffice/sections/Shift.jsx', 'src/backoffice/sections/StaffManager.jsx',
  'src/backoffice/sections/headoffice', 'src/staff', 'src/surfaces/StaffSurface.jsx',
  'src/surfaces/ManagerSurface.jsx', 'src/surfaces/OwnerSurface.jsx', 'src/surfaces/TimeClockSurface.jsx',
  'src/surfaces/ExitSurveySurface.jsx', 'src/surfaces/OnboardingSignSurface.jsx', 'src/surfaces/manager',
  'src/surfaces/owner', 'src/lib/manager', 'src/lib/hq', 'src/lib/headOffice.js', 'src/lib/boSections.js',
  'src/lib/aiActions.js', 'src/lib/aiAlerts.js', 'src/lib/aiImpact.js', 'src/lib/aiManagerView.js',
  'src/lib/aiTools.js', 'src/lib/aiRequest.js', 'src/lib/aiRequestBuild.js', 'src/lib/askAi.js',
  'src/lib/ownerTodo.js', 'src/lib/ownerDetail.js', 'src/lib/ownerHeadOffice.js', 'src/lib/ownerBasis.js',
  'src/lib/ownerCompare.js', 'src/lib/ownerMix.js', 'src/lib/ownerPeriod.js', 'src/lib/ownerStock.js',
  'src/lib/wfDashboardRules.js', 'src/lib/posClockIn.js', 'src/lib/staffInvite.js', 'src/lib/staffAuth.js',
  'src/lib/staffRoster.js', 'src/lib/shiftReport.js', 'src/lib/tipping.js', 'src/lib/pushConfig.js',
  'src/lib/pushRegister.js', 'src/lib/scheduleCtx.js', 'supabase/functions/workforce-clock',
  'supabase/functions/workforce-compute', 'supabase/functions/workforce-exit',
  'supabase/functions/workforce-onboarding', 'supabase/functions/staff-portal', 'supabase/functions/team-chat',
  'supabase/functions/ai-shift-manager', 'supabase/functions/ai-assistant', 'supabase/functions/ai-actions',
  'supabase/functions/ai-morning-brief', 'supabase/functions/ai-notify', 'supabase/functions/ai-ops-agents',
  'supabase/functions/ai-ledger', 'supabase/functions/manager-approve', 'supabase/functions/manager-snapshot',
  'supabase/functions/owner-snapshot', 'supabase/functions/create-user', 'supabase/functions/qbo-payroll',
  'supabase/functions/xero-payroll', 'supabase/functions/ops-escalate', 'supabase/functions/trading-report',
  'supabase/functions/_shared/acaHours.js', 'supabase/functions/_shared/aiActions.js',
  'supabase/functions/_shared/aiAssistantCore.js', 'supabase/functions/_shared/aiCaller.ts',
  'supabase/functions/_shared/aiImpact.js', 'supabase/functions/_shared/aiMeter.ts',
  'supabase/functions/_shared/aiNotify.js', 'supabase/functions/_shared/aiSpend.js',
  'supabase/functions/_shared/aiVenueTools.js', 'supabase/functions/_shared/availabilityChoices.js',
  'supabase/functions/_shared/availabilityWhen.js', 'supabase/functions/_shared/caOvertime.js',
  'supabase/functions/_shared/cashTips.js', 'supabase/functions/_shared/chatFilter.js',
  'supabase/functions/_shared/clockSheet.js', 'supabase/functions/_shared/docRequests.js',
  'supabase/functions/_shared/exitSurvey.js', 'supabase/functions/_shared/headOffice.js',
  'supabase/functions/_shared/holidayAdjust.js', 'supabase/functions/_shared/leaveBlocks.js',
  'supabase/functions/_shared/linkedShifts.js', 'supabase/functions/_shared/managerAccess.js',
  'supabase/functions/_shared/multiSiteOvertime.js', 'supabase/functions/_shared/onboardingOpen.js',
  'supabase/functions/_shared/openShiftApplicants.js', 'supabase/functions/_shared/openShiftRules.js',
  'supabase/functions/_shared/openShiftsHidden.js', 'supabase/functions/_shared/opsAgents.js',
  'supabase/functions/_shared/ownerPeriod.js', 'supabase/functions/_shared/ownerSnapshot.js',
  'supabase/functions/_shared/payAdjust.js', 'supabase/functions/_shared/payPremiums.js',
  'supabase/functions/_shared/payrollEmployers.js', 'supabase/functions/_shared/primaryLocation.js',
  'supabase/functions/_shared/publicHolidays.js', 'supabase/functions/_shared/qboPayrollFile.js',
  'supabase/functions/_shared/qboPayrollPlan.js', 'supabase/functions/_shared/shiftClockTarget.js',
  'supabase/functions/_shared/shiftManager.js', 'supabase/functions/_shared/staffAddress.js',
  'supabase/functions/_shared/staffIdRules.js', 'supabase/functions/_shared/staffNotify.ts',
  'supabase/functions/_shared/tipCredit.js', 'supabase/functions/_shared/tipLedger.js',
  'supabase/functions/_shared/tradingSales.js', 'supabase/functions/_shared/usBreaks.js',
  'supabase/functions/_shared/usPto.js', 'supabase/functions/_shared/usTipPool.js',
  'supabase/functions/_shared/wfAudit.js', 'supabase/functions/_shared/xeroPayrollPlan.js',
  'supabase/functions/_shared/companyStaffAccess.js', 'supabase/functions/_shared/regionPack.js',
  'src/backoffice/sections/AiUsagePanel.jsx',
  'src/backoffice/components/ChatBell.jsx',
  // 5.12.313, release 3: the POS, the kitchen and the paper, and the order words in Back Office
  'src/App.jsx', 'src/store', 'src/components', 'src/surfaces/BarSurface.jsx', 'src/surfaces/CheckoutModal.jsx',
  'src/surfaces/OrdersHub.jsx', 'src/surfaces/OtherSurfaces.jsx', 'src/surfaces/PINScreen.jsx',
  'src/surfaces/POSSurface.jsx', 'src/surfaces/MPOSSurface.jsx', 'src/surfaces/PairingScreen.jsx',
  'src/surfaces/PaxTerminal.jsx', 'src/surfaces/TablesSurface.jsx', 'src/surfaces/OperationsSurface.jsx',
  'src/surfaces/bookings', 'src/surfaces/waitlist', 'src/surfaces/kds', 'src/surfaces/mpos',
  'src/lib/aamva.js', 'src/lib/bookings', 'src/lib/cashDenominations.js', 'src/lib/comboLines.js',
  'src/lib/customerDetailsRule.js', 'src/lib/declineMessage.js', 'src/lib/delivery', 'src/lib/discountWords.js',
  'src/lib/itemSticker.js', 'src/lib/kds', 'src/lib/orderNextStep.js', 'src/lib/payments', 'src/lib/print',
  'src/lib/printerDialects.js', 'src/lib/productionRouting.js', 'src/lib/reportSites.js',
  'src/lib/saleVatGuard.js', 'src/lib/salesBreakdown.js', 'src/lib/salesMixView.js', 'src/lib/soldAs.js',
  'src/lib/taxRule.js', 'src/lib/tillOrderType.js', 'src/lib/tillVatGate.js', 'src/lib/voidRules.js', 'src/lib/db.js',
  'src/lib/msm/msmOrderTypes.js', 'src/sync', 'src/backoffice/BackOfficeApp.jsx',
  'src/lib/activity.js', 'src/lib/msm/msmRisk.js', 'src/lib/msm/msmSummary.js', 'supabase/functions/_shared/ezcaterCatering.js',
  ...['CateringOrders', 'CateringSettings', 'Challenge21', 'Challenge21Report', 'DeliveriesBoard', 'DeviceProfiles', 'DiscountManager', 'EODClose',
    'FloorPlanBuilder', 'KioskSettings', 'LocationSettings', 'MenuManager', 'MenuVisualizer', 'OnlineOrdering', 'OrderScreens',
    'PackageBuilder', 'PaxTerminals', 'PerMenuPricingTiers', 'PrintMenu', 'PrintRouting', 'PrinterRegistry', 'TableBookings',
    'TaxManager', 'Transactions', 'UnresolvedPayments', 'WaitlistConfig', 'Wastage'].map((n) => `src/backoffice/sections/${n}.jsx`),
  'src/backoffice/sections/discounts', 'src/backoffice/sections/reports',
  'supabase/functions/_shared/soldAs.js', 'supabase/functions/_shared/readerLock.js', 'supabase/functions/_shared/readerTip.js',
  'supabase/functions/_shared/saleVat.js', 'supabase/functions/_shared/noShowCharge.js', 'supabase/functions/adyen-modify',
  'supabase/functions/adyen-terminal-events', 'supabase/functions/adyen-terminal-charge', 'supabase/functions/terminal-job-cancel',
  'supabase/functions/report-export/rules.js',
];

// 5.12.314, release 4: the rest of Back Office and every list it draws from. WORDS only: dates, times,
// temperatures and paper sizes there are release 5, so these are not in CHECKED yet.
const WORDS_CHECKED = [
  'src/backoffice', 'src/lib', 'src/surfaces/website',
  'supabase/functions/_shared/customerAppBrand.js',
  'supabase/functions/customer-app-admin', 'supabase/functions/ezcater-connect', 'supabase/functions/loyalty-earn',
  'supabase/functions/loyalty-redeem',
];
// Not screens, or not a US venue's screens: [path, why].
const NOT_A_SCREEN = [
  ['src/lib/changelog.js', 'the release notes: a record of what was written at the time'],
  ['src/lib/fixtures', 'samples the tests read'],
  ['src/lib/ukWordScan.js', 'this check'],
  ['src/lib/i18n.js', "the kiosk's English: its own us block holds the US lines (release 1, pinned by the kiosk tests)"],
  ['src/backoffice/sections/xero', 'no US venue uses Xero (16 Dec 2026: 0 of 6 connected), though the page opens there: do these when one does'],
  ['src/backoffice/sections/XeroIntegration.jsx', 'no US venue uses Xero (16 Dec 2026: 0 of 6 connected), though the page opens there: do these when one does'],
  ['src/surfaces/website/siteStyles.js', 'a stylesheet: its words are comments'],
  ['src/lib/msm/msmDemo.js', 'the practice data behind ?demo, never a venue'],
  ['src/lib/stock/stockRegion.js', 'the tax words of stock, UK and US side by side'],
  ['src/surfaces/website/blocks/schema.js', 'block names the AI and the server read too: puckFields.js changes them as they are drawn (pinned in backOfficeWords.test.js)'],
  ['src/lib/accounting', 'no US venue uses Xero (16 Dec 2026: 0 of 6 connected), though the page opens there: do these when one does'],
];
const notAScreen = (file) => /[fF]ixtures?\.js$/.test(file) || NOT_A_SCREEN.some(([p]) => file === p || file.startsWith(`${p}/`));

// [file, words in the line, how many, why it may stay]
const W = 'src/backoffice/sections/workforce/';
const S = 'supabase/functions/';
const ALLOWED = [
  // ── release 4 ──
  ['src/lib/msm/msmWords.js', '(Eat in|eat in|', 6, 'the pattern planWords finds our own phrases with'],
  ['src/lib/msm/msmWords.js', 'VAT\\b)', 1, 'the pattern planWords finds our own phrases with'],
  ['src/lib/msm/msmWords.js', "back to the product's VAT)", 1, 'the pattern planWords finds our own phrases with'],
  ['src/lib/printMenu.js', 'is added to your bill', 1, "the starting note: serviceNoteText changes it by the venue's own currency"],
  ['src/backoffice/sections/website/helpers.js', 'Classic, centred', 1, 'a list of names: Branding.jsx changes it where it is drawn'],
  ['supabase/functions/booking-widget/manage.ts', 'cancelled', 1, 'a line saved in the activity feed, the same at every venue'],
  ['src/store/index.js', 'collected)', 1, 'stamps earned: the same in the US'],
  ['src/surfaces/OrdersHub.jsx', 'cancelled', 1, 'the name of a queued save, for the log'],
  ['src/backoffice/sections/stock/suppliers/DeliveryExceptionsPanel.jsx', 'own holiday rules', 1, 'public holidays, as the US says it'],
  ['src/lib/taxRule.js', 'the VAT maths failed on the lines, venue def', 1, 'a note kept with the sale: no screen draws it'],
  ['src/backoffice/sections/Customers.jsx', 'Collects', 1, 'earning stamps: the same in the US'],
  ['src/backoffice/sections/LoyaltyManager.jsx', 'Collect stamps, free item when the card is f', 1, 'earning stamps: the same in the US'],
  ['src/backoffice/sections/LoyaltyManager.jsx', 'Collect', 1, 'earning stamps: the same in the US'],
  ['src/backoffice/sections/LoyaltyManager.jsx', 'Stamps to collect', 1, 'earning stamps: the same in the US'],
  ['src/backoffice/sections/LoyaltyManager.jsx', 'Customer collects', 1, 'earning stamps: the same in the US'],
  ['src/backoffice/sections/LoyaltyManager.jsx', 'stamps collected · Reward:', 1, 'earning stamps: the same in the US'],
  ['src/backoffice/sections/OrderPad.jsx', 'ex VAT', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/backoffice/sections/QuickBooksIntegration.jsx', 'Supplier bills', 1, "a supplier's bill: the US says bill too"],
  ['src/backoffice/sections/QuickBooksIntegration.jsx', 'Each posted supplier invoice goes to QuickBo', 1, "a supplier's bill: the US says bill too"],
  ['src/backoffice/sections/QuickBooksIntegration.jsx', 'For the month end stock journal (Bills tab).', 1, "a supplier's bill: the US says bill too"],
  ['src/backoffice/sections/QuickBooksIntegration.jsx', 'Could not read the bills.', 1, "a supplier's bill: the US says bill too"],
  ['src/backoffice/sections/QuickBooksIntegration.jsx', 'Bill', 1, "a supplier's bill: the US says bill too"],
  ['src/backoffice/sections/QuickBooksIntegration.jsx', 'Each supplier invoice posted in Purchasing g', 1, "a supplier's bill: the US says bill too"],
  ['src/backoffice/sections/QuickBooksIntegration.jsx', 'Post the test records into this QuickBooks T', 1, "a supplier's bill: the US says bill too"],
  ['src/backoffice/sections/QuickBooksIntegration.jsx', 'Bills', 1, "a supplier's bill: the US says bill too"],
  ['src/backoffice/sections/QuickBooksIntegration.jsx', 'Posts a made up day the way ServOS will post', 1, "a supplier's bill: the US says bill too"],
  ['src/backoffice/sections/UberDirect.jsx', 'subsidise', 1, 'the saved value, never shown'],
  ['src/backoffice/sections/marketing/Forms.jsx', 'Collect names, emails and phone numbers on y', 1, 'to gather, not an order: the same in the US'],
  ['src/backoffice/sections/msm/MsmDetails.jsx', 'Shows a Bar tab VAT row. Bar tabs have no pr', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/backoffice/sections/msm/MsmProductSheet.jsx', 'Eat in', 1, 'a list of names: activeWord changes it where it is drawn'],
  ['src/backoffice/sections/msm/MsmProductSheet.jsx', 'Takeaway', 1, 'a list of names: activeWord changes it where it is drawn'],
  ['src/backoffice/sections/msm/MsmProductSheet.jsx', 'Collection', 1, 'a list of names: activeWord changes it where it is drawn'],
  ['src/backoffice/sections/msm/MsmProductSheet.jsx', 'Extra categories it also shows in, on the PO', 1, 'to remove, not food: the same in the US'],
  ['src/backoffice/sections/msm/MsmPublish.jsx', 'Changes collect in a draft. Pick one to see', 1, 'to gather, not an order: the same in the US'],
  ['src/backoffice/sections/msm/MultiSiteMenu.jsx', 'Your changes collect in this draft until you', 1, 'to gather, not an order: the same in the US'],
  ['src/backoffice/sections/produce/RechargeStatement.jsx', 'the bill did not send', 1, "a supplier's bill: the US says bill too"],
  ['src/backoffice/sections/produce/RechargeStatement.jsx', 'Bill', 1, "a supplier's bill: the US says bill too"],
  ['src/backoffice/sections/produce/RecipesSite.jsx', 'ex VAT)', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/backoffice/sections/purchasing/InvoiceSplit.jsx', 'Split saved. Send to Xero posts one bill wit', 1, "a supplier's bill: the US says bill too"],
  ['src/backoffice/sections/purchasing/InvoicesSite.jsx', 'New unit cost (ex VAT)', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/backoffice/sections/purchasing/InvoicesSite.jsx', 'No VAT', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/backoffice/sections/purchasing/InvoicesSite.jsx', 'Check the box if the line total above include', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/backoffice/sections/purchasing/OrdersCompany.jsx', 'CANCELLED', 1, 'the saved value, never shown'],
  ['src/backoffice/sections/purchasing/PurchaseOrdersSite.jsx', 'CANCELLED', 1, 'the saved status: activeWord changes it where it is drawn'],
  ['src/backoffice/sections/purchasing/PurchaseOrdersSite.jsx', 'Line (ex VAT)', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/backoffice/sections/stock/items/StockItemsSplit.jsx', 'No purchase VAT set for this item. Set it on', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/backoffice/sections/stock/items/StockItemsSplit.jsx', 'ex VAT', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/backoffice/sections/stock/items/StockItemsSplit.jsx', 'inc VAT →', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/backoffice/sections/stock/items/StockItemsSplit.jsx', '% VAT', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/backoffice/sections/stock/suppliers/DeliveryExceptionsPanel.jsx', 'Exceptions and holidays', 1, 'public holidays, as the US says it'],
  ['src/backoffice/sections/stock/suppliers/SupplierOrderRulesTab.jsx', 'Exceptions and holidays', 1, 'public holidays, as the US says it'],
  ['src/backoffice/sections/website/Blog.jsx', 'No posts yet. Posts help Google find you: ne', 1, 'a first post, not a course'],
  ['src/backoffice/sections/website/helpers.js', '. Use our live menu, ordering, loyalty and g', 1, 'a first post, not a course'],
  ['src/lib/billingPlans.js', 'Starter', 1, 'the name of a ServOS plan'],
  ['src/lib/customerImport.js', 'stamps collected', 1, 'a column name in a file from another system'],
  ['src/lib/msm/msmLock.js', 'VAT', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/lib/msm/msmLock.js', 'VAT by order type', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/lib/msm/msmPublishView.js', 'VAT rate', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/lib/msm/msmPublishView.js', 'VAT by order type', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/lib/msm/msmStatus.js', 'Empty so far. Your changes collect here unti', 1, 'to gather, not an order: the same in the US'],
  ['src/lib/msm/msmStatus.js', 'They collect in a draft', 1, 'to gather, not an order: the same in the US'],
  ['src/lib/msm/msmWords.js', ', online and ezCater takeout. Blank uses the', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/lib/msm/msmWords.js', 'VAT rate', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/lib/msm/msmWords.js', 'VAT by order type', 2, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/lib/msm/msmWords.js', 'VAT', 3, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/lib/saasNewVenue.js', 'Starter', 2, 'the name of a ServOS plan'],
  ['src/lib/stock/importMappers.js', 'Purchase VAT', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/lib/stock/importMappers.js', 'Price with VAT', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/lib/stock/importMappers.js', 'Price includes VAT', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/lib/stock/itemPageRules.js', 'Purchase VAT', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/lib/stock/poItemList.js', 'ex VAT', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/lib/stock/purchasingWords.js', 'ex VAT', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/lib/stock/supplierListRules.js', 'VAT', 1, "the UK side: the venue's own tax words are shown at a US venue (activeTaxText or stockTaxWords)"],
  ['src/lib/stock/transferRules.js', 'CANCELLED', 1, 'the saved value, never shown'],
  ['src/lib/website/publishTerms.js', 'You confirm that you own, or hold a valid li', 1, 'the terms a customer accepts: one text, the same everywhere'],
  ['src/lib/website/publishTerms.js', 'ServOS does not promise that the website wil', 1, 'the terms a customer accepts: one text, the same everywhere'],
  ['supabase/functions/_shared/customerAppBrand.js', 'Accent colour must be a 6 digit hex like #A6', 1, 'an answer: MobileAppBrand changes it where it is shown'],
  ['supabase/functions/_shared/customerAppBrand.js', 'Not a 6 digit hex colour:', 1, 'an answer: MobileAppBrand changes it where it is shown'],
  ['supabase/functions/customer-app-admin/index.ts', 'no organisation for this login', 1, 'an answer: MobileAppBrand changes it where it is shown'],
  ['supabase/functions/customer-app-admin/index.ts', 'That app id belongs to another organisation', 2, 'an answer: MobileAppBrand changes it where it is shown'],
  ['supabase/functions/customer-app-admin/index.ts', 'This organisation already has the app "', 1, 'an answer: MobileAppBrand changes it where it is shown'],
  ['supabase/functions/ezcater-connect/index.ts', 'this venue has no organisation, so a connect', 1, 'an answer: errorWords changes it where it is shown'],
  ['supabase/functions/ezcater-connect/index.ts', 'this organisation is already connected to ez', 1, 'an answer: errorWords changes it where it is shown'],
  ['supabase/functions/loyalty-earn/index.ts', 'That stamp card programme could not be found', 1, 'an answer: stampAdjust changes it in Back Office'],
  ['supabase/functions/loyalty-redeem/index.ts', 'Stamp card programme not found or inactive', 1, 'an answer: commitRedemptions changes it where staff read it'],
  ['src/surfaces/online/BookingWidget.jsx', 'Authorised', 2, "Adyen's own result code, never shown"],
  ['supabase/functions/booking-widget/index.ts', 'Authorised', 1, "Adyen's own result code, never shown"],
  ['src/surfaces/website/WebsiteSurface.jsx', 'collection', 1, 'a price key, never shown'],
  // "collect" as in earning points, which the US says too
  ['src/surfaces/customer/CustomerPortal.jsx', 'start collecting rewards', 1, 'earning rewards: the same in the US'],
  ['src/surfaces/customer/CustomerPortal.jsx', 'agree to collect rewards', 2, 'earning rewards: the same in the US'],
  ['src/surfaces/customer/CustomerPortal.jsx', 'You collect:', 1, 'earning points: the same in the US'],
  ['src/surfaces/customer/CustomerPortal.jsx', 'points to collect right now', 1, 'earning points: the same in the US'],
  ['src/surfaces/KioskApp.jsx', 'Do you collect rewards?', 1, 'earning rewards: the same in the US'],
  ['src/surfaces/CustomerDisplaySurface.jsx', 'ollect points', 2, 'earning points: the same in the US'],
  ['src/lib/counterOrder.js', 'Counter collect', 1, 'the default name: counterLabel changes it for a US venue'],
  ['src/lib/orderScreen/orderScreenStatus.js', 'Ready to collect', 1, 'our saved default: boardWords changes it on the screen'],
  ['src/lib/orderScreen/orderScreenStatus.js', 'Collected', 1, 'our saved default: boardWords changes it on the screen'],
  ['src/lib/orderScreen/orderScreenStatus.js', 'walk', 1, 'a pattern that reads names platforms send, never shown'],
  ['src/lib/orderScreen/orderScreenStatus.js', 'Keep collected orders', 1, 'a Back Office message (release 4)'],
  ['src/lib/orderScreen/orderScreenStatus.js', 'colour', 3, 'Back Office messages (release 4)'],
  ['src/lib/customerRates.js', 'VAT', 2, 'shown through activeTaxText (VatGateNotice and the checkouts)'],
  ['src/lib/kioskVat.js', 'VAT rates', 2, 'shown through activeTaxText (KioskVatGate)'],
  ['src/lib/receiptTax.js', 'VAT', 3, 'never reached for a US venue: taxTermFor answers Sales Tax first'],
  ['src/lib/sendReceipt.js', '<!-- VAT breakdown -->', 1, 'a comment in the email, never shown'],
  ['src/lib/printDoc.js', 'COLLECT', 3, 'money to take from the guest: the same in the US'],
  ['src/lib/printDoc.js', 'collect on delivery', 1, 'money to take from the guest: the same in the US'],
  ['supabase/functions/_shared/message-types.ts', 'Standard VAT (20%)', 2, 'the sample in the Back Office preview'],
  ['supabase/functions/_shared/message-types.ts', 'Collection Point', 1, 'Back Office: the name of a tag'],
  ['supabase/functions/_shared/message-types.ts', 'Sent when a', 3, 'Back Office: what a message is for'],
  ['supabase/functions/_shared/message-types.ts', 'VAT-compliant', 2, 'Back Office: what a message is for'],
  ['supabase/functions/_shared/message-types.ts', 'is ready for collection at', 1, 'the UK text; US_DEFAULTS has the US one'],
  ['supabase/functions/_shared/message-types.ts', 'loyalty programme! You can now', 1, 'US_WORDS_IN changes it'],
  ['supabase/functions/_shared/message-types.ts', 'ancelled', 5, 'US_WORDS_IN changes it, and the name of the message in Back Office'],
  ['supabase/functions/_shared/bookingGuest.js', 'This booking is cancelled.', 1, 'manage.ts changes it for a US guest'],
  ['supabase/functions/_shared/bookingHost.js', 'This payment paid the bill', 1, 'an answer: RefundPanel says it the venue\'s way where it is shown'],
  ['supabase/functions/booking-widget/manage.ts', 'goes back to the guest unless the bill uses it', 1, 'a note for the venue on the booking'],
  ['supabase/functions/booking-reminders/index.ts', 'kind must be changed or cancelled', 1, 'an answer to the app, never shown'],
  ['supabase/functions/loyalty-otp/index.ts', 'not authorised', 2, 'an answer to a Back Office tool, never a guest'],
  ['supabase/functions/marketing-segments/index.ts', 'not in this organisation', 1, 'an answer to Back Office (release 4)'],
  // ── release 2 ──
  [`${W}WfChat.jsx`, 'Rota', 1, 'a list of names: activeWord changes it where it is drawn'],
  [`${W}WfLeave.jsx`, 'ake away', 4, 'taking hours off a balance, not food: the same in the US'],
  [`${W}WfOnboarding.jsx`, 'collect their', 1, 'to gather a document, not an order: the same in the US'],
  [`${W}WfPayroll.jsx`, 'Surname', 1, 'the UK bank file: a US venue leaves for exportUsCsv first'],
  [`${W}WfPayroll.jsx`, 'Holiday', 8, 'the UK bank file: a US venue leaves for exportUsCsv first'],
  [`${W}WfPayroll.jsx`, 'Sort code', 1, 'the UK bank file: a US venue leaves for exportUsCsv first'],
  [`${W}WfPay.jsx`, 'Contract (Zero hours', 1, 'a fixed line: activeWordsIn changes it where it is drawn'],
  [`${W}WfRota.jsx`, 'Rota changed after publishing', 1, 'a saved audit line, the same at every venue'],
  [`${W}WfRota.jsx`, 'rota change(s) for', 1, 'a saved audit line, the same at every venue'],
  [`${W}WfRota.jsx`, 'Build a one-week rota.', 1, 'what the AI model is sent, never shown'],
  [`${W}WfRota.jsx`, 'Shifts already on the rota', 1, 'what the AI model is sent, never shown'],
  [`${W}WfRota.jsx`, 'Target labour cost', 1, 'what the AI model is sent, never shown'],
  [`${W}WfSettings.jsx`, 'Fortnightly (2 weeks)', 1, 'a list of names: a US venue reads Every two weeks where it is drawn'],
  [`${W}WfSettings.jsx`, 'holidays.', 1, 'US federal holidays: public holidays, not time off'],
  [`${W}WfSettings.jsx`, 'Federal holiday %', 1, 'US federal holidays: public holidays, not time off'],
  ['src/backoffice/sections/Workforce.jsx', 'Rota', 1, 'the UK page names: a US venue gets its own just below'],
  ['src/backoffice/sections/Workforce.jsx', 'Schedule & labour', 1, 'the UK page names: a US venue gets its own just below'],
  ['src/backoffice/sections/Workforce.jsx', 'New starter setup', 1, 'the UK page names: a US venue gets its own just below'],
  ['src/backoffice/sections/Workforce.jsx', 'Tronc / tips', 1, 'the UK page names: tipPoolName gives the US one'],
  ['src/backoffice/sections/Workforce.jsx', 'accrued holiday UNTAKEN', 1, 'a US venue reads leaverBalanceWords instead'],
  ['src/backoffice/sections/Workforce.jsx', 'OVERDRAWN on holiday', 1, 'a US venue reads leaverBalanceWords instead'],
  ['src/backoffice/sections/reports/Tips.jsx', 'keeps the tips they collected', 1, 'tips a person took, not an order: the same in the US'],
  ['src/backoffice/sections/reports/Tips.jsx', 'Managers are excluded by default', 1, 'tips a person took, not an order: the same in the US'],
  ['src/backoffice/sections/AiUsagePanel.jsx', 'own Anthropic bill', 1, "a supplier's bill, not a guest's check"],
  ['src/backoffice/sections/reports/DailyTrading.jsx', 'collected for the tax authority', 2, 'tax taken for the state, not an order: the same in the US'],
  ['src/backoffice/sections/headoffice/HqNumbers.jsx', 'Labor or labour', 1, 'says both spellings work in the file'],
  ['src/staff/StaffShiftSwaps.jsx', 'Cancelled', 1, 'a list of names: venueWord changes it where it is drawn'],
  ['src/staff/docTemplates.js', 'STATEMENT OF MAIN TERMS', 1, 'the UK contract, never offered at a US venue'],
  ['src/staff/payLaw.js', 'Tronc', 2, 'the UK side: the same line gives Tip pool to a US venue'],
  ['src/staff/timesheetHistory.js', 'ota', 3, 'a list of names: fieldLabel changes it for a US venue'],
  ['src/staff/rotaRules.js', 'on approved leave', 1, 'a reason: the Schedule page changes it where it is drawn'],
  ['src/staff/wfData.js', 'staff leaver', 1, 'the name of a save that no screen calls now'],
  ['src/staff/wfData.js', 'Zero hours', 1, 'a list of names: contractWord changes it for a US venue'],
  ['src/staff/wfClash.js', 'on unpaid leave', 1, 'a list of names: clashWarnings changes it for a US venue'],
  ['src/staff/wfClash.js', 'on holiday', 1, 'clashWarnings says on time off at a US venue'],
  ['src/surfaces/StaffSurface.jsx', 'holiday', 1, 'the saved leave type, never shown'],
  ['src/lib/hq/data.js', 'cash back in the safe', 1, 'a saved ledger note, the same at every venue'],
  ['src/lib/hq/departments.js', 'Cancelled', 1, 'a list of names: activeWord changes it where it is drawn'],
  ['src/lib/hq/safeLedger.js', 'Cancelled', 1, 'a list of names: activeWord changes it where it is drawn'],
  ['src/lib/hq/targets.js', 'labour', 1, 'a list of names: HqTargets changes it where it is drawn'],
  ['src/lib/hq/targets.js', 'Labour', 4, 'a list of names: HqTargets changes it where it is drawn'],
  ['src/lib/boSections.js', 'Tax & VAT', 1, 'the UK menu names: US_LABELS gives the US one'],
  ['src/lib/boSections.js', 'Rota', 1, 'the UK menu names: US_LABELS gives the US one'],
  ['src/lib/boSections.js', 'Tronc / tips', 1, 'the UK menu names: US_LABELS gives the US one'],
  ['src/lib/boSections.js', 'Wastage', 1, 'the UK menu names: US_LABELS gives the US one'],
  ['src/lib/aiManagerView.js', 'Open rota', 1, 'a list of names: AiManager changes it where it is drawn'],
  ['src/lib/aiTools.js', 'before VAT', 1, 'what the AI model reads, never shown'],
  ['src/lib/ownerDetail.js', 'Eat in', 1, 'a list of names: orderTypeLabel changes it for a US venue'],
  ['src/lib/ownerDetail.js', 'Takeaway', 1, 'a list of names: orderTypeLabel changes it for a US venue'],
  ['src/lib/ownerDetail.js', 'Collection', 1, 'a list of names: orderTypeLabel changes it for a US venue'],
  ['src/lib/ownerBasis.js', 'ncluding VAT', 2, 'the UK side: taxWord has already answered for a US venue'],
  ['src/lib/shiftReport.js', 'VAT', 4, 'the UK side: taxWord has already answered for a US venue'],
  ['src/lib/shiftReport.js', 'Money collected', 1, 'money taken: the same in the US'],
  [`${S}workforce-clock/index.ts`, 'PIN not recognised', 1, 'the Time Clock writes its own words for this answer'],
  [`${S}manager-approve/index.ts`, 'PIN not recognised', 1, 'the security check answers one spelling; pinWords.js changes it where it is shown'],
  [`${S}team-chat/index.ts`, 'PIN not recognised', 2, 'the security check answers one spelling; pinWords.js changes it where it is shown'],
  [`${S}_shared/aiCaller.ts`, 'PIN not recognised', 2, 'the security check answers one spelling; pinWords.js changes it where it is shown'],
  [`${S}workforce-compute/index.ts`, 'Holiday accrual is off for this country.', 1, 'only for a country with neither UK nor US rules'],
  [`${S}staff-portal/index.ts`, 'valid sort code', 1, 'a venue that holds bank details, which a US one never does'],
  [`${S}ai-shift-manager/index.ts`, 'not authorised', 2, 'an answer to a timed job, never shown'],
  [`${S}ai-morning-brief/index.ts`, 'not authorised', 2, 'an answer to a timed job, never shown'],
  [`${S}ai-notify/index.ts`, 'not authorised', 2, 'an answer to a timed job, never shown'],
  [`${S}ai-ops-agents/index.ts`, 'not authorised', 2, 'an answer to a timed job, never shown'],
  [`${S}ai-assistant/index.ts`, 'before VAT', 1, 'what the AI model reads, never shown'],
  [`${S}xero-payroll/index.ts`, 'Xero organisation', 1, 'UK payroll only, and Xero\'s own word'],
  [`${S}_shared/aiActions.js`, '"labour":false', 2, 'the shape the AI model must answer in'],
  [`${S}_shared/aiActions.js`, 'worth a look that is not an action', 2, 'what the AI model is told, never shown'],
  [`${S}_shared/aiActions.js`, 'The JSON names stay', 1, 'the shape the AI model must answer in'],
  [`${S}_shared/aiActions.js`, 'bullets: 3 to 6', 3, 'what the AI model is told, never shown'],
  [`${S}_shared/aiAssistantCore.js`, 'net sales (after discounts', 6, 'what the AI model is told, never shown'],
  [`${S}_shared/aiAssistantCore.js`, 'never "rota"', 7, 'the list of words the AI must not use at a US venue'],
  [`${S}_shared/aiAssistantCore.js`, 'This person may not see', 2, 'what the AI model is told, never shown'],
  [`${S}_shared/aiSpend.js`, 'Build rota with AI', 1, 'a list of names: the AI panels change it where it is drawn'],
  [`${S}_shared/aiVenueTools.js`, 'Orders waiting now', 1, 'what the AI model is told, never shown'],
  [`${S}_shared/exitSurvey.js`, 'Rota or shift patterns', 1, 'a list of names: reasonLabel changes it for a US venue'],
  [`${S}_shared/holidayAdjust.js`, 'add or take away', 1, 'taking hours off a balance, not food: the same in the US'],
  [`${S}_shared/openShiftRules.js`, 'not on the published rota', 1, 'a list of answers: notPublished changes it for a US venue'],
  [`${S}_shared/ownerSnapshot.js`, 'labour targets', 1, 'the name of a read in the log, never shown'],
  [`${S}_shared/payAdjust.js`, 'Holiday pay correction', 1, 'the UK name: the same line holds the US one'],
  [`${S}_shared/regionPack.js`, 'SIA Licence', 1, 'a UK document, on no US list'],
  // ── release 3 ──
  ['src/backoffice/sections/CateringSettings.jsx', 'a busy holiday', 1, 'a public holiday, as the US says it'],
  ['src/backoffice/sections/CateringSettings.jsx', 'collection', 1, 'the saved order type: the word beside it is the venue\'s'],
  ['src/backoffice/sections/CateringSettings.jsx', 'takeaway', 1, 'the saved order type: the word beside it is the venue\'s'],
  ['supabase/functions/_shared/ezcaterCatering.js', 'ancelled', 6, 'a flag saved on the order and log lines: Orders and the catering list change them where they are drawn'],
  ['supabase/functions/_shared/ezcaterCatering.js', 'already collected (finished)', 1, 'a line in the log, never shown'],
  ['src/backoffice/BackOfficeApp.jsx', 'Tax & VAT', 1, 'the UK page names: boSections routeLabel gives the US one'],
  ['src/backoffice/BackOfficeApp.jsx', 'Wastage', 1, 'the UK page names: boSections routeLabel gives the US one'],
  ['src/backoffice/sections/KioskSettings.jsx', 'Collect points', 1, 'earning points: the same in the US'],
  ['src/backoffice/sections/KioskSettings.jsx', 'to collect points', 1, 'earning points: the same in the US'],
  ['src/backoffice/sections/LocationSettings.jsx', 'Holidays / one-off', 1, 'public holidays, as the US says it'],
  ['src/backoffice/sections/OnlineOrdering.jsx', 'and bills at end', 1, 'to bill, the verb: the same in the US'],
  ['src/backoffice/sections/OrderScreens.jsx', 'After it is collected', 1, 'a list of names: activeWordsIn changes it where it is drawn'],
  ['src/backoffice/sections/TaxManager.jsx', 'county and city rate', 1, 'a US county, in a US only hint'],
  ['src/backoffice/sections/UnresolvedPayments.jsx', 'has to be collected again', 2, 'money to be taken: the same in the US'],
  ['src/backoffice/sections/reports/Payments.jsx', 'Total collected', 3, 'money taken: the same in the US'],
  ['src/backoffice/sections/reports/SalesSummary.jsx', 'VAT', 1, 'the UK side: taxWord has already answered for a US venue'],
  ['src/backoffice/sections/reports/SalesSummary.jsx', 'Money collected', 1, 'money taken: the same in the US'],
  ['src/backoffice/sections/reports/ZReport.jsx', 'VAT', 1, 'the UK side: taxWord has already answered for a US venue'],
  ['src/backoffice/sections/reports/ZReport.jsx', 'MONEY COLLECTED', 1, 'money taken: the same in the US'],
  ['src/backoffice/sections/reports/StockCogs.jsx', 'Labour', 2, 'a list of names: activeWordsIn changes it where it is drawn'],
  ['src/backoffice/sections/reports/StockPurchases.jsx', 'VAT', 2, 'the UK names: stockTaxWords gives the US ones where they are drawn'],
  ['src/components/AIChat.jsx', 'User cancelled this action', 1, 'what the AI model is told, never shown'],
  ['src/components/SplitModal.jsx', 'split bill', 1, 'the name of a busy flag, never shown'],
  ['src/lib/bookings/bookingGuest.js', 'This booking is cancelled.', 1, 'the copy of the server file: booking-widget says it the venue way before the guest reads it'],
  ['src/lib/bookings/bookingPayment.js', 'the booking was cancelled', 1, 'a reason saved with the refund, the same at every venue'],
  ['src/lib/bookings/standRules.js', 'Venue cancelled', 1, 'a saved reason: the host stand says it the venue way where it is drawn'],
  ['src/lib/cashDenominations.js', 'bills', 7, 'dollar bills: banknotes, which the US calls bills'],
  ['src/lib/kds/kdsSettings.js', 'with status colour', 1, 'a list of names: the settings sheet changes it where it is drawn'],
  ['src/lib/payments/adyenAdminRows.js', 'street, town, postcode', 1, 'the ServOS admin screen, used by our own staff'],
  ['src/lib/payments/cardSendLock.js', 'is not on this bill', 1, 'a rule file with no imports: CheckoutModal changes it where it is shown'],
  ['src/lib/reportSites.js', 'production centres', 1, 'the name of a read in the log, never shown'],
  ['src/lib/salesBreakdown.js', 'VAT', 5, 'the UK side: taxWord has already answered for a US venue'],
  ['src/lib/salesBreakdown.js', 'oney collected', 2, 'money taken: the same in the US'],
  ['src/lib/salesMixView.js', 'including VAT', 1, 'the UK line: a US venue reads STRIP_NOTE_ADDED_TAX or STRIP_NOTE_INCL_TAX'],
  ['src/lib/taxRule.js', 'VAT', 2, 'kept for the record of a sale: no screen draws these words'],
  ['src/store/index.js', 'Starters', 1, 'the sample menu a new screen starts from before a venue loads'],
  ['src/store/index.js', 'Mains', 1, 'the sample menu a new screen starts from before a venue loads'],
  ['src/store/index.js', 'Card machine payment cancelled', 2, 'a reason saved with the gift card, the same at every venue'],
  ['src/store/index.js', 'cancelled at the table', 1, 'a reason saved with the booking, the same at every venue'],
  ['src/store/index.js', 'Collection', 2, 'the word a channel receipt is given: receiptOrderType changes it where it prints'],
  ['src/surfaces/BarSurface.jsx', 'ollect', 2, 'money to be taken: the same in the US'],
  ['src/surfaces/OrdersHub.jsx', 'shortfall must be collected', 2, 'money to be taken: the same in the US'],
  ['src/surfaces/OrdersHub.jsx', 'Collect via terminal', 1, 'money to be taken: the same in the US'],
  ['src/surfaces/TablesSurface.jsx', 'cancelled at the table', 1, 'a reason saved with the booking, the same at every venue'],
  ['src/surfaces/bookings/ServicePeriodsEditor.jsx', 'Holidays and refits', 1, 'public holidays, as the US says it'],
  ['src/surfaces/mpos/MReceiptPrompt.jsx', 'to collect it', 1, 'to fetch a receipt, not an order: the same in the US'],
  ['src/lib/soldAs.js', 'Takeaway', 1, 'a list of names: each screen passes activeWord, which changes it'],
  ['src/lib/soldAs.js', 'Collection', 1, 'a list of names: each screen passes activeWord, which changes it'],
  ['supabase/functions/_shared/soldAs.js', 'Takeaway', 1, 'a list of names: each screen passes activeWord, which changes it'],
  ['supabase/functions/_shared/soldAs.js', 'Collection', 1, 'a list of names: each screen passes activeWord, which changes it'],
  ['src/lib/bookings/noShowCharge.js', 'Cancelled', 1, 'an answer: the host stand says it the venue way where it is shown'],
  ['src/lib/bookings/noShowCharge.js', 'The charge was cancelled', 1, 'an answer: the host stand says it the venue way where it is shown'],
  ['src/lib/bookings/noShowCharge.js', 'Outside the scope of VAT', 2, 'saved with the sale: the accounts post by this name'],
  ['supabase/functions/_shared/noShowCharge.js', 'Cancelled', 1, 'an answer: the host stand says it the venue way where it is shown'],
  ['supabase/functions/_shared/noShowCharge.js', 'The charge was cancelled', 1, 'an answer: the host stand says it the venue way where it is shown'],
  ['supabase/functions/_shared/noShowCharge.js', 'Outside the scope of VAT', 2, 'saved with the sale: the accounts post by this name'],
  ['supabase/functions/_shared/readerTip.js', ', bill', 1, 'a saved note the next run reads back, never shown'],
  ['supabase/functions/_shared/readerTip.js', 'cancelled', 2, 'a list of reasons: mismatchAlert changes it for a US venue'],
  ['supabase/functions/_shared/readerTip.js', 'bill', 6, 'a list of reasons and lines: mismatchAlert changes them for a US venue'],
  ['supabase/functions/_shared/saleVat.js', 'VAT', 4, 'the UK words: flaggedLines reads them through taxText'],
  ['supabase/functions/adyen-modify/index.ts', 'PIN not recognised', 1, 'an answer: RefundPanel says it the venue way where it is shown'],
  ['supabase/functions/adyen-modify/index.ts', 'comes off their bill', 2, 'an answer: RefundPanel says it the venue way where it is shown'],
  ['supabase/functions/report-export/rules.js', 'Cancelled.', 1, 'an answer: ExportStatus writes its own line for this'],
  ['supabase/functions/report-export/rules.js', 'That export was cancelled.', 1, 'an answer: ErrorLine says it the venue way where it is shown'],
  ['supabase/functions/report-export/rules.js', 'not authorised', 1, 'a refusal to a program, never shown'],
  ['supabase/functions/terminal-job-cancel/index.ts', 'cancelled on the reader', 1, 'the code beside it is what the POS reads, never shown'],
];

// Dates and times: [file, words in the line, how many, why it may stay]
const FORMATS_ALLOWED = [
  ['src/surfaces/online/OnlineCheckout.jsx', 'const collectionTimeLabel', 2, 'the stored order time, HH:MM for every venue, never shown as it is'],
  ['src/surfaces/gift/GiftBalanceSurface.jsx', "month: 'short', year: 'numeric'", 1, "'Dec 2026' reads the same in both countries"],
  ['src/surfaces/orderScreen/OrderStatusScreen.jsx', 'return true', 1, 'checks a time zone exists, prints nothing'],
  ['src/surfaces/website/hours.js', 'const wd', 1, 'reads the weekday for a key, prints nothing'],
  ['src/surfaces/GroupOrderSurface.jsx', 'const fmt', 1, 'reads the clock for a sum, prints nothing'],
  ['src/surfaces/GroupOrderSurface.jsx', "weekday: 'long'", 1, 'a weekday name alone: the same in both countries'],
  ['src/lib/orderScreen/orderScreenLayout.js', "'en-US' : 'en-GB'", 1, 'the board clock already picks the US way by the venue time zone'],
  ['src/lib/orderScreen/orderScreenLayout.js', '${date}, ${time}', 1, 'both parts are already written the venue way just above'],
  ['src/lib/printDoc.js', 'sideBySide(', 1, 'both parts are already written the venue way just above'],
  ['src/lib/openingHours.js', 'const fmt', 1, 'reads the clock for a sum, prints nothing'],
  ['supabase/functions/_shared/bookingGuest.js', 'format(0)', 1, 'checks a time zone exists, prints nothing'],
  ['supabase/functions/_shared/bookingGuest.js', 'const f = new', 1, 'reads the clock for a sum, prints nothing'],
  ['supabase/functions/_shared/bookingGuest.js', "weekday: 'long', day: 'numeric'", 1, 'the UK words; every guest message and page replaces them with dayLong'],
  ['supabase/functions/_shared/bookingHost.js', 'const parts', 1, 'reads the clock for a sum, prints nothing'],
  ['supabase/functions/_shared/bookingHost.js', 'to confirm your table at', 1, 'booking-host passes the date and time already in the venue way'],
  ['supabase/functions/order-notify/index.ts', 'const parts', 1, 'reads the clock for the minutes sum, prints nothing'],
  ['supabase/functions/booking-widget/index.ts', 'const parts', 2, 'reads the clock for a sum, prints nothing'],
  ['supabase/functions/booking-widget/manage.ts', 'const after', 1, 'the guest page reads it through dayLong; the note beside it is the saved activity line'],
  ['supabase/functions/booking-host/index.ts', 'const parts', 2, 'reads the clock for a sum, prints nothing'],
  ['supabase/functions/booking-host/index.ts', "weekday: 'short'", 1, 'the UK side: a US venue reads dayShort beside it'],
  ['supabase/functions/booking-host/index.ts', 'No table is free for', 1, 'the UK side: a US venue reads hhmmText in the same line'],
  ['supabase/functions/gift-fulfill/index.ts', 'Valid until', 1, "'December 2026' reads the same in both countries"],
  ['supabase/functions/gift-resend/index.ts', 'Valid until', 1, "'December 2026' reads the same in both countries"],
  ['supabase/functions/review-request/index.ts', 'const hour', 1, 'reads the hour for a sum, prints nothing'],
  // ── release 2 ──
  [`${W}WfRota.jsx`, 'const parts', 1, 'reads the clock for a sum, prints nothing'],
  [`${W}WfRota.jsx`, 'const dayLabel', 1, 'the UK text: a US venue reads shiftWords beside it'],
  [`${W}WfTimesheets.jsx`, "hm: new Intl", 1, 'a machine HH:MM for a time box, never printed'],
  ['src/backoffice/sections/AiManager.jsx', 'const hhmm', 1, 'every other venue keeps the format it had; a US one takes localeTimeString'],
  ['src/backoffice/sections/headoffice/hqUi.jsx', 'localeFor', 1, 'picks the US way from the currency itself'],
  ['src/staff/ChatReports.jsx', "locale = 'en-GB'", 2, 'a default: every caller passes the venue\'s own'],
  ['src/staff/StaffChat.jsx', "locale = 'en-GB'", 1, 'a default: every caller passes the venue\'s own'],
  ['src/staff/chatModel.js', "locale = 'en-GB'", 1, 'a default: StaffChat and ChatBell, the only two that call it, pass the venue\'s own (pinned below)'],
  ['src/staff/staffDates.js', "locale = 'en-GB'", 2, 'a default: every caller passes the venue\'s own'],
  ['src/staff/timesheetHistory.js', "locale = 'en-GB'", 1, 'a default: a US venue is asked for by name'],
  ['src/staff/ClockCard.jsx', 'only before staff-portal', 1, 'an old server only: today\'s sends the venue clock'],
  ['src/surfaces/StaffSurface.jsx', 'LOCALE =', 2, 'the snapshot\'s region sets it to the venue\'s own'],
  ['src/surfaces/manager/ManagerChat.jsx', 'ctx.locale', 2, 'the venue\'s own comes first'],
  ['src/surfaces/manager/ManagerKitchen.jsx', 'nextDelivery(', 1, 'a machine HH:MM for a sum, never printed'],
  ['src/surfaces/manager/ManagerTeam.jsx', 'const toHM', 1, 'a machine HH:MM for a time box, never printed'],
  ['src/surfaces/owner/OwnerHeadOffice.jsx', 'projects.open', 1, 'a count of open projects, not a time'],
  ['src/lib/scheduleCtx.js', 'const parts', 1, 'reads the clock for a sum, prints nothing'],
  [`${S}staff-portal/openShifts.ts`, 'const parts', 1, 'reads the clock for a sum, prints nothing'],
  [`${S}manager-approve/index.ts`, 'const hmIn', 1, 'a machine HH:MM for a sum, never printed'],
  [`${S}manager-snapshot/index.ts`, 'parseShiftMs', 1, 'builds a moment for a sum, prints nothing'],
  [`${S}manager-snapshot/index.ts`, 'const hm = new', 1, 'a machine HH:MM for a sum, never printed'],
  [`${S}_shared/aiAssistantCore.js`, 'NumberFormat', 1, 'money, and it already asks the currency'],
  [`${S}_shared/aiSpend.js`, "month: 'long'", 1, 'the day the AI allowance starts again, in words (release 4)'],
  [`${S}_shared/openShiftApplicants.js`, "country === 'US' ? 'en-US'", 1, 'already asks the country'],
  [`${S}_shared/opsAgents.js`, 'maximumFractionDigits', 2, 'a number, not a date: 1,234.5 in both countries'],
  [`${S}_shared/payAdjust.js`, 'ADJ_MAX_AMOUNT', 1, 'a number, not a date: 1,234 in both countries'],
  [`${S}_shared/payPremiums.js`, "weekday: 'short', hourCycle", 1, 'reads the clock for a pay sum, prints nothing'],
  [`${S}_shared/regionPack.js`, "locale: 'en-GB'", 1, 'the UK pack itself'],
  [`${S}_shared/regionPack.js`, 'DD/MM/YYYY', 2, 'the UK and Irish packs themselves'],
  // ── release 3 ──
  ['src/backoffice/sections/CateringOrders.jsx', 'const event_time', 1, 'a stored HH:MM, never shown as it is'],
  ['src/backoffice/sections/Challenge21.jsx', 'Saved {activeUsWords', 1, 'every other venue keeps the format it had'],
  ['src/backoffice/sections/DeliveriesBoard.jsx', 'd.eta ? (activeUsWords', 1, 'every other venue keeps the format it had'],
  ['src/backoffice/sections/PaxTerminals.jsx', 'Last seen ${activeUsWords', 1, 'every other venue keeps the format it had'],
  ['src/backoffice/sections/reports/AdyenPayments.jsx', 'toLocaleString(cur === \'USD\'', 1, 'a number with commas: the same in both countries'],
  ['src/backoffice/sections/reports/BookingPaymentsReport.jsx', 'day.slice(5)', 1, 'the UK side: a US venue reads storedTime in the same line'],
  ['src/backoffice/sections/reports/BookingsReport.jsx', 'localeCompare', 2, 'sorts the rows, prints nothing'],
  ['src/backoffice/sections/reports/CashDrawer.jsx', 'roll.open', 1, 'how many drawers are open, not a time'],
  ['src/backoffice/sections/reports/StockDashboard.jsx', 'toLocaleString', 2, 'a number with commas: the same in both countries'],
  ['src/backoffice/sections/reports/StockDaysOnHand.jsx', 'toLocaleString', 2, 'a number with commas: the same in both countries'],
  ['src/backoffice/sections/reports/StockTargetsPanel.jsx', 'toLocaleString', 1, 'a number with commas: the same in both countries'],
  ['src/backoffice/sections/reports/reportKit.jsx', 'toLocaleString', 1, 'a number with commas: the same in both countries'],
  ['src/components/StockItemPicker.jsx', 'toLocaleString', 6, 'a number with commas: the same in both countries'],
  ['src/components/CardAdoptedBanner.jsx', 'Approved at {time}', 1, 'already the venue way: the helper that made it knows the country'],
  ['src/components/ConfigSyncBanner.jsx', 'Pushed by', 1, 'already the venue way: the helper that made it knows the country'],
  ['src/components/DeliveriesPanel.jsx', 'const legBit', 2, 'already the venue way: the helper that made it knows the country'],
  ['src/surfaces/OrdersHub.jsx', 'leg.time', 2, 'already the venue way: the helper that made it knows the country'],
  ['src/surfaces/OrdersHub.jsx', 'legs.dropoff.time', 1, 'already the venue way: the helper that made it knows the country'],
  ['src/lib/bookings/bookingGuest.js', 'format(0)', 1, 'checks a time zone exists, prints nothing'],
  ['src/lib/bookings/bookingGuest.js', 'const f = new', 1, 'reads the clock for a sum, prints nothing'],
  ['src/lib/bookings/bookingGuest.js', 'weekday: \'long\', day: \'numeric\'', 1, 'the UK words; every guest message and page replaces them with dayLong'],
  ['src/lib/bookings/editRules.js', 'timeZone: tz || undefined', 1, 'the UK side: a US venue takes the 12 hour clock just above'],
  ['src/lib/bookings/venueClock.js', 'new Intl.DateTimeFormat(\'en-GB\'', 1, 'the UK side: a US venue takes the 12 hour clock just above'],
  ['src/lib/bookings/venueClock.js', 'when.toLocaleTimeString', 1, 'the UK side: a US venue takes the 12 hour clock just above'],
  ['src/lib/payments/venueFees.js', 'return true', 1, 'checks a time zone exists, prints nothing'],
  ['src/lib/payments/venueTime.js', 'machine ? \'en-CA\'', 1, 'the UK side: a US venue leaves just above'],
  ['src/lib/payments/venueTime.js', 'return tz.trim()', 1, 'checks a time zone exists, prints nothing'],
  ['src/store/bookingsSlice.js', 'const parts', 1, 'reads the clock for a sum, prints nothing'],
  ['src/store/index.js', 'slots.push', 1, 'the stored pickup time, HH:MM for every venue: the form shows it through storedTime'],
  ['src/surfaces/kds/KDSSurface.jsx', 'hour12: false', 2, 'the UK side: a US venue takes the 12 hour clock just above'],
  ['src/surfaces/mpos/MCustomerCapture.jsx', 'errors.time', 1, 'what is wrong with the time box, in words'],
  ['src/surfaces/mpos/MVoiceOrder.jsx', 'r.lang', 1, 'the language the microphone listens for, never shown'],
  ['src/lib/bookings/noShowCharge.js', 'timeZone: tz || \'Europe/London\'', 1, 'the clock the server says in its own answer about a charge'],
  ['supabase/functions/_shared/noShowCharge.js', 'timeZone: tz || \'Europe/London\'', 1, 'the clock the server says in its own answer about a charge'],
];

function filesOf(path, out = []) {
  const full = join(ROOT, path);
  if (statSync(full).isDirectory()) {
    for (const f of readdirSync(full)) if (f !== 'preview') filesOf(`${path}/${f}`, out);
  } else if (/\.(jsx?|ts)$/.test(path) && !/\.test\.|fixture/i.test(path)) out.push(path);
  return out;
}
const read = (file) => readFileSync(join(ROOT, file), 'utf8');

// Every hit that is not on the allowed list, and every allowed entry the code no longer needs.
function sweep(find, allowed, files = CHECKED.flatMap((p) => filesOf(p))) {
  const left = allowed.map((a) => a[2]);
  const bad = [];
  for (const file of files) {
    for (const hit of find(read(file), { ts: file.endsWith('.ts') })) {
      const i = allowed.findIndex(([f, words], n) => f === file && left[n] > 0 && hit.text.includes(words));
      if (i >= 0) left[i] -= 1; else bad.push(`${file}:${hit.line}  "${hit.word}"  in  ${hit.text}`);
    }
  }
  return { bad, unused: allowed.filter((_, n) => left[n] > 0).map((a) => `${a[0]}: ${a[1]}`) };
}

test('no UK only word is typed straight into what a guest or the team reads', () => {
  const files = [...new Set([...CHECKED.flatMap((p) => filesOf(p)), ...WORDS_CHECKED.flatMap((p) => filesOf(p)).filter((f) => !notAScreen(f))])];
  const { bad, unused } = sweep(ukWordsIn, ALLOWED, files);
  assert.deepEqual(bad, [], `UK only words a US venue would read. Mark them [[like this]] in venueText, or use venueWord:\n${bad.join('\n')}`);
  assert.deepEqual(unused, [], 'these are gone from the code: take them off ALLOWED');
});

test('no date or time a guest reads is written the UK way, or the browser\'s, past venueDates.js', () => {
  const { bad, unused } = sweep(ukFormatsIn, FORMATS_ALLOWED);
  assert.deepEqual(bad, [], `Use venueDates.js (dayLong, dayShort, hhmmText, localeDateString, localeTimeString):\n${bad.join('\n')}`);
  assert.deepEqual(unused, [], 'these are gone from the code: take them off FORMATS_ALLOWED');
});

test('a line that asks the country: the UK side may keep its words, the US side and everything else may not', () => {
  const words = (code) => ukWordsIn(code).map((h) => h.word);
  // the side only the UK reads
  for (const code of [
    "const a = us ? 'Tip pool' : 'The tronc';", "const a = pack.country === 'US' ? 'Schedule' : 'The rota';",
    "const a = pack.country !== 'US' ? 'The rota' : 'Schedule';", "const a = activeUsWords() ? 'PTO' : 'Your holiday';",
    "const a = ukHoliday(pack) ? 'Your holiday' : 'PTO';", "const a = <>{currency === 'GBP' && <p>The tronc</p>}</>;", "const a = !us ? 'The rota' : 'Schedule';",
  ]) assert.deepEqual(words(code), [], code);
  // the US side, a side a US venue can reach, and a test that says nothing about the country
  assert.deepEqual(words("const a = us ? 'The rota' : 'The tronc';"), ['rota']);
  assert.deepEqual(words("const a = pack.country === 'UK' ? 'The tronc' : 'The rota';"), ['rota'], 'not the UK can still be the US');
  assert.deepEqual(words("const a = open && us ? 'Schedule' : 'The rota';"), ['rota'], 'a closed one at a US venue reads it');
  assert.deepEqual(words("const a = ready ? 'The rota' : 'Loading';"), ['rota']);
  assert.deepEqual(words("const a = <>{us && <p>The rota</p>}</>;"), ['rota']);
});

test('the staff words: one of each kind is caught, on a screen, in a text, an email and an answer from the server', () => {
  const words = (code, o) => ukWordsIn(code, o).map((h) => h.word);
  assert.deepEqual(words('const a = <button>Publish rota</button>;'), ['rota']);
  assert.deepEqual(words("const a = <td>{h}h rota'd</td>;"), ['rota']);
  assert.deepEqual(words('const a = <EmptyState title="No tronc runs yet" />;'), ['tronc']);
  assert.deepEqual(words("showToast('Holiday approved', 'success');"), ['Holiday']);
  assert.deepEqual(words('const sms = `Hi ${first}, your rota for ${week}:`;'), ['rota']);
  assert.deepEqual(words("const html = `<p>Annual leave</p><p>Pick the new starter</p>`;"), ['Annual leave', 'new starter']);
  assert.deepEqual(words("if (bad) return json({ error: 'Enter a valid sort code' }, 400);", { ts: true }), ['sort code']);
  assert.deepEqual(words('const a = <label>Surname</label>;'), ['Surname']);
  assert.deepEqual(words("const a = { label: 'Paid fortnightly' };"), ['fortnightly']);
  assert.deepEqual(words('const a = <b>Labour %</b>;'), ['Labour']);
  assert.deepEqual(words('const a = <button>Request leave</button>;'), ['Request leave']);
  assert.deepEqual(words("const a = { key: 'leave', lbl: 'Leave requests' };"), ['Leave requests']);
  assert.deepEqual(words('const a = <div>Rules applied: availability, approved leave, rest.</div>;'), ['approved leave']);
  assert.deepEqual(words('const a = <option value="unpaid">Unpaid leave</option>;'), ['Unpaid leave']);
  assert.deepEqual(words("confirm(`Archive ${name} as a leaver?`);"), ['leaver']);
  assert.deepEqual(words("const tabs = [['leavers', `Leavers (${n})`]];"), ['Leavers']);
  assert.deepEqual(words('const a = <option value="zeroHours">Zero hours</option>;'), ['Zero hours']);
  assert.deepEqual(words("if (s.status === 'leaver' || tab === 'leavers' || s.contractType === 'zeroHours') go();"), [], 'saved values and keys');
  assert.deepEqual(words('const a = <p>Sick and parental leave always go through.</p>;'), [], 'what the US says too');
  assert.deepEqual(words("db.from('activity_events').insert({ kind: 'rota', title: 'Asked for a shift', body: 'Open the Rota' });"), ['Rota'], 'a line saved for a person to read');
  assert.deepEqual(words("db.from('wf_time_off').insert({ type: 'holiday', status: 'cancelled' });"), [], 'a saved value');
  // handed to the list, or not a word at all
  assert.deepEqual(words("const a = <b>{activeText('Publish [[rota]]')}</b>;"), []);
  assert.deepEqual(words("const a = activeWordsIn(m.label, ['labour']);"), []);
  assert.deepEqual(words("load('rota'); const t = { type: 'holiday' }; if (r.type === 'holiday') go();"), [], 'saved values and keys');
  assert.deepEqual(words('const a = <Badge tone="grey">Off</Badge>;'), [], 'a colour name the code uses');
});

test('the POS, the kitchen and the paper: one of each kind is caught, and the right ways pass', () => {
  const words = (code, o) => ukWordsIn(code, o).map((h) => h.word);
  assert.deepEqual(words("const TYPES = [{ id: 'takeaway', label: 'Takeaway' }, { id: 'collection', label: 'Collection' }];"), ['Takeaway', 'Collection'], 'an order type button');
  assert.deepEqual(words("const K = { takeaway: { key: 'takeaway', label: 'TAKEAWAY' } };"), ['TAKEAWAY'], 'a kitchen screen badge');
  assert.deepEqual(words("b.line(type === 'eat_in' ? 'EAT IN' : 'ORDER');"), ['EAT IN'], 'a printed line');
  assert.deepEqual(words('const a = <button>Print bill</button>;'), ['bill'], 'a payment button');
  assert.deepEqual(words("const a = { label: 'Mark collected' };"), ['collected'], 'a status');
  assert.deepEqual(words("const a = c === 1 ? 'Course 1 · Starters' : 'Course 2 · Mains';"), ['Starters', 'Mains'], 'our own course names');
  assert.deepEqual(words("return { title: 'Payment cancelled', advice: 'Card needs authorisation' };"), ['cancelled', 'authorisation'], 'a card message');
  assert.deepEqual(words("const a = 'was pre-authorised, the bank re-authorises it';"), ['authorised', 're-authorises'.slice(3)], 'after pre- and re-');
  assert.deepEqual(words('const a = <div>production centres</div>;'), ['centres'], 'print routing');
  assert.deepEqual(words("const a = <h1>Wastage</h1>;"), ['Wastage']);
  assert.deepEqual(words("const K = { get label() { return activeWord('TAKEAWAY'); } };"), [], 'read when it is drawn');
  assert.deepEqual(words("if (order.type === 'collection') setStatus('collected'); route({ serviceType: 'eat_in' });"), [], 'codes');
});

test('a default locale is only a default: every screen that writes a chat time or a staff app day passes the venue\'s own', () => {
  const calls = (file, fn) => read(file).split('\n').filter((l) => !/^\s*(\/\/|\*|import)/.test(l)).flatMap((l) => l.split(`${fn}(`).slice(1).map((r) => {
    let depth = 1; let i = 0; for (; depth && i < r.length; i += 1) depth += r[i] === '(' ? 1 : r[i] === ')' ? -1 : 0;
    return r.slice(0, i - 1);
  }));
  const chat = [...calls('src/staff/StaffChat.jsx', 'timeLabel'), ...calls('src/backoffice/components/ChatBell.jsx', 'timeLabel')];
  assert.equal(chat.length, 4);
  for (const c of chat) assert.match(c, /, (locale|venueLocale\(getActiveCurrencyCode\(\)\))$/, c);
  const days = ['src/staff/StaffShiftSwaps.jsx', 'src/surfaces/StaffSurface.jsx'].flatMap((f) => [...calls(f, 'dayText'), ...calls(f, 'timeText')]);
  assert.equal(days.length, 7);
  for (const c of days) assert.match(c, /, (locale|LOCALE)$/, `${c}: an options object there writes the day the phone's way`);
});

test('a [[marked]] word never reaches a screen with its marks on (the review of 5.12.314 found one)', () => {
  // A marked line must sit inside a call that takes the marks out, or be one of these lists, which are.
  const DRAWN_THROUGH = new Set([
    'src/backoffice/sections/produce/RecipeAllergensTab.jsx', // activeText(label)
    'src/lib/marketingSites.js',                              // activeText(SHARED_NOTE)
    'src/lib/orderScreen/orderScreenStatus.js',               // boardWords
    'src/surfaces/online/BookingWidget.jsx',                  // courseLabel
    'src/surfaces/online/OrderTracker.jsx',                   // activeText(step.label)
    'supabase/functions/booking-widget/index.ts',             // venueText, DUE_LABEL and COURSE_LABEL
  ]);
  const bad = [];
  for (const file of [...new Set(['src', 'supabase/functions'].flatMap((p) => filesOf(p)))]) {
    const code = read(file);
    if (!code.includes('[[') || /ukWordScan|unmarkWords|changelog/.test(file)) continue;
    for (const line of markedOutside(code, { ts: file.endsWith('.ts') })) if (!DRAWN_THROUGH.has(file)) bad.push(`${file}:${line}`);
  }
  assert.deepEqual(bad, []);
});

test('every allowed line says why', () => {
  for (const [file, words, n, why] of [...ALLOWED, ...FORMATS_ALLOWED]) assert.ok(file && words && n > 0 && why.length > 10, `${file}: ${words}`);
});

test('the date and time check catches each kind, and lets the venue way through', () => {
  const kinds = (code, o) => ukFormatsIn(code, o).map((h) => h.word);
  assert.deepEqual(kinds("const a = d.toLocaleDateString('en-GB', { day: 'numeric' });"), ['en-GB']);
  assert.deepEqual(kinds("const a = new Intl.DateTimeFormat('en-GB', {}).format(d);"), ['en-GB']);
  assert.deepEqual(kinds("const a = d.toLocaleDateString(undefined, { day: 'numeric' });"), ["the browser's own format"]);
  assert.deepEqual(kinds('const a = d.toLocaleTimeString();'), ["the browser's own format"]);
  assert.deepEqual(kinds('const a = <b>{booking.time}</b>;'), ['raw time']);
  assert.deepEqual(kinds('const a = `Table at ${bk.start_time}`;'), ['raw time']);
  assert.deepEqual(kinds('const a = `Table at ${String(bk.start_time).slice(0, 5)}`;'), ['raw time']);
  assert.deepEqual(kinds('const a = <b>{w.open} to {w.close}</b>;'), ['raw time', 'raw time']);
  assert.deepEqual(kinds('const a = <input placeholder="DD/MM/YYYY" />;'), ['dd/mm']);
  assert.deepEqual(kinds('const a: string = `At ${o.collection_time}`;', { ts: true }), ['raw time']);
  assert.deepEqual(kinds("const a = <b>{hhmmText(booking.time, venue)} {dayLong(booking.date)}</b>;"), []);
  assert.deepEqual(kinds('const a = order.time && <b>Booked</b>; send({ time: bk.start_time });'), []);
});

test('the check catches a UK word, and lets the right ways through', () => {
  const words = (code, o) => ukWordsIn(code, o).map((h) => h.word);
  assert.deepEqual(words("const a = <div>Ready for collection</div>;"), ['collection']);
  assert.deepEqual(words("const a = <b>{x ? 'Delivery' : 'Collection'}</b>;"), ['Collection']);
  assert.deepEqual(words("const a = <b>{x ? 'delivery' : 'collection'}</b>;"), ['collection'], 'a lone lower case word that is drawn');
  assert.deepEqual(words("const a = `Order is ${x ? 'cancelled' : 'open'}`;"), ['cancelled']);
  assert.deepEqual(words("const a = <input placeholder=\"Postcode\" />;"), ['Postcode']);
  assert.deepEqual(words("throw new Error('Code not recognised');"), ['recognised']);
  assert.deepEqual(words("const m: string = 'Your bill is ready';", { ts: true }), ['bill']);
  assert.deepEqual(words('const a = <b>Ready to collect</b>;'), ['collect']);
  assert.deepEqual(words("const a = 'Collected today';"), ['Collected']);
  assert.deepEqual(words('const a = <button>Add to basket</button>;'), ['basket']);
  assert.deepEqual(words("const a = t('k2.basket.pay'); track('basket_open'); open('basket');"), [], 'keys and events are not words');
  // right: marked, or asked for by name
  assert.deepEqual(words("const a = venueText('Ready for [[collection]]', venue);"), []);
  assert.deepEqual(words("const a = venueWord('Collection', venue);"), []);
  assert.deepEqual(words("const a = activeTaxText('Could not load VAT rates.');"), []);
  // not words on screen: keys, saved values, imports, class names, comparisons
  assert.deepEqual(words("import x from './collection.js'; if (t === 'collection') set({ status: 'cancelled' });"), []);
  assert.deepEqual(words("const a = <div className=\"Bill collection\" />;"), []);
});
