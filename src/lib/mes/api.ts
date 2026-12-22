/**
 * פעולות השרת של הרצפה: חזית אחת לכל המסכים.
 *
 * הקוד מחולק לפי תחום בתיקייה api/ (פירוט מלא ב־docs/מבנה-הקוד.md):
 *   core       יסודות: שגיאות, settle, ניקוי קלט, הרשאות
 *   seed       פתיחת מפעל וגרסת ניסיון
 *   numbering  מספור הזמנות, פקעות, קומבינציות ותעודות
 *   orders     קליטת הזמנות, לקוחות ופריטים
 *   workorder  קריאת פקע
 *   movements  יומן תנועות: צילום מצב, רישום ושחזור
 *   stock      מלאי למשלוח (מוכן / נלקח / זמין) — מקום אחד
 *   sheet      גיליון מאוחד ממסך השחרור
 *   mail       תיבות מייל ותור אישורים
 *   lookup     מסך השאילתא וכרטיס פקע
 *   open       פתיחת פקע, העתקה, צד B ואיחוד
 *   release    ניתוב ושחרור לרצפה
 *   delivery   תעודות משלוח, חשבשבת ותעודה חתומה
 *   delivery-desk  מסך התעודות: חיפוש, פירוט, ביטול עם החזרת מלאי, הערות, לוג וייצוא
 *   delivery-mail  שליחת תעודה במייל לכתובות שבכרטיס הלקוח
 *   notes-mail     התעודות המסומנות במייל, מייל לכל לקוח, עם קישור חתימה משותף
 *   station    מסך העובד: סטאפ, ריצה, כמויות, סיום שלב
 *   live       זמן אמת וסדר העבודה בתחנות
 *   stages     שלבי הייצור של המפעל: הוספה, שם, סדר, הסרה
 *   inquiry    שאילתא, תנועות וביטול, גרפים
 *   people     עובדים, הרשאות ומכונות
 *
 * כללים טהורים (בלי מסד, משותפים לדפדפן ולשרת) בתיקייה rules/.
 */

// הקוד עצמו מחולק לפי תחום בתיקייה api/. הקובץ הזה רק מייצא את אותם שמות כמו קודם,
// כך שכל המסכים ממשיכים לייבא מ־"@/lib/mes/api" בלי שינוי.
export { formatOrderCode } from "./api/core";
export { bootstrap } from "./api/seed";
export { peekNumbers } from "./api/numbering";
export { getNumbering, setNumbering, type NumberingRow, type NumberingState } from "./api/numbering-settings";
export { listOpenOrders, deleteOpenOrders, listCancelledOpen, restoreOpenOrders, type CancelledLine, listOrders, createOrder, listCustomers, listItems, listCustomerItems, searchItems, readOrderFile, saveCustomer, listAgents, customerBoard, setCustomerAgent, createPurchaseOrder, getOrderConfirmation, sendOrderForApproval, approvalMail, type OrderConfirmation } from "./api/orders";
export { orderYears, previewPurge, purgeOldOrders, PURGE_MODES, type OrderYear, type PurgePreview, type PurgeMode } from "./api/order-archive";
export { listItemsPage, getItemCard, createItem, updateItem, setItemStatus, itemDuplicates, mergeItems, ITEMS_PAGE, type ItemRow, type ItemCardView, type ItemHistory, type ItemChange, type DuplicateGroup } from "./api/items";
export { importBatch, importRows, runImportBatch, runImportRows, type ImportBatchInput, type ImportBatchResult, type ImportRowsInput, type ImportRowsResult } from "./api/data-import";
export { registryLookup, findCustomerMatches, createCustomer, getCustomerIntake, updateCustomer, type RegistryAnswer, type CustomerMatch, type CustomerIntakeView } from "./api/customer-intake";
export { customerUsage, deleteCustomer, mergeCustomer } from "./api/customer-delete";
export { customerSites, saveCustomerSites, shipInfoText, MAX_SHIP_LOCATIONS, type CustomerSites, type ShipLocation } from "./api/customer-sites";
export { listOpenedOrders, getOpenedOrder, saveOrderDraft, listOrderDrafts, getOrderDraft, deleteOrderDraft, updateOpenedOrder, cancelOpenedOrder, ORDER_PAGE_SIZE, type OrderEdit, type OpenedOrderItem, type OrderChangeEntry, type OpenedOrder, type OpenedOrderRow, type OrderDraftRow } from "./api/order-book";
export { checkOrderNo } from "./api/order-no-check";
export { checkOrderLines } from "./api/order-hash-check";
export { readOrderStream } from "./api/order-read";
export { getWo } from "./api/workorder";
export { findRepeats, searchCopyJobs, suggestCopyJobs, type CopySuggest, advanceOrder, mergeOrders, renameCombo, leaveCombo, dissolveCombo, comboCopyQuestions, applySlotPlan, peekCombCode, type RepeatSource, type MergeResult } from "./api/open";
export { saveRoute, applySharedProcess, listRelease, saveReleaseLine, releaseOneUnit, releaseWork, gilionMates, type ReleaseLine, type GilionMate } from "./api/release";
export { noteToSign, signNotesTogether, type SignListNote } from "./api/sign-many";
export { createSignLink, revokeSignLink, signLinkState, signLinkView, signLinkDoc, signByLink, reportLinkProblem, type SignLinkState, type SignLinkView, type SignLinkNote } from "./api/sign-link";
export { waSignView, waSignDoc, waSignSubmit, waSignProblem, waSignSettings, waSignSettingsSave, waSignCustomer, waSignCustomerSave, waSignSend, waSignSendPlan, waSignRevoke, waSignNoteState, type WaCustomer, type WaCustomerSigner, type WaSendPlan } from "./api/wa-sign";
export { createStopConfirm, stopConfirmView, answerStopConfirm, type ConfirmDefaults, type ConfirmPublic, type StopConfirmState } from "./api/stop-confirm";
export { weekPlanView, planJob, type WeekPlanView, type WeekDay, type WeekJob, type WeekTruckDay, type WeekExtWaiting } from "./api/week-plan";
export { logixExceptionsView, ackLogixException, logixProposalsView, decideLogixProposal, proposeLogix, setRequestedDate, setPromisedDate, setLogisticsBotLogixScopes, type LogixException, type LogixProposal } from "./api/logix-ops";
export { dayPlanView, assignTruck, computeDayPlan, saveStopOrder, approveDayPlan, setNotePlace, findPlaces, saveTruckSettings, setDeparture, type DayPlanView, type DayPlan, type DayNote, type TruckSettings } from "./api/truck-plan";
export { approvalChecksView, otifView, type ApprovalChecksView, type OtifView } from "./api/logix";
export { assignTrucks, markDelivered, replanHere, dispatchLive, decideRouteRequest, setPhoneKind, locateNotes, splitJob, mergeJob, setPlanQty, setPartMethod, setGatePin, customerPlaces, setDeliveryPlace, addressPickNeeds, type DispatchLive, type RequestView, type CustomerPlace, type PlanQtyResult, type PartMethodResult } from "./api/dispatch";
export { checkNotesInHash, type NoteHashCheck } from "./api/hash-query";
export { saveVehicle, setDeviceActive, setVehiclePhone, setTrailer, setDriverName, setStopNote, setLoaded, setTruckCapacity, setCardFields, cardProposalsView, decideCardProposal, addComplaint, setAgentPhone, CARD_FIELDS, EQUIPMENT_LABEL, type CardProposal } from "./api/deliveries-plan";
export { deliveriesChangesView, type ChangesView } from "./api/deliveries";
export { reserveReportView, reserveCompareView, decideDuplicate, type ReserveReport, type ReserveCompare } from "./api/reserve";
export { deliveriesMissingView, deliveriesSummaryView, deliveryActionsView, logisticsBotView, createLogisticsBotKey, revokeLogisticsBotKey, setLogisticsBotGroup, setLogisticsBotGroupSend, refreshLogisticsBotGroups, type MissingView, type SummaryView, type ActionsView, type LogisticsBotView } from "./api/deliveries";
export { logixView, setLogixSettings, setTruckTrial, uploadPaperProof, decidePaperProof, releaseHashWithoutSignature, type LogixView } from "./api/logix-partial";
export { approvePalletQa, setQaScope, palletQaView, type QaView } from "./api/logix-qa";
export { trucksView, addDriverDevice, newPairCode, revokeDriverDevice, undoSignature, createTruckShare, revokeTruckShare, truckShareView, type TruckRow, type TruckShareView, pairRequestsView, decidePairRequest, type PairRequestRow } from "./api/trucks";
export { listShipCandidates, listDeliveries, orderPallets, type OrderPallet, createDelivery, updateDeliveryDraft, getDelivery, noteBySignCode, issueDelivery, cancelDelivery, attachPod, confirmShipped, receiveSignedNote, type ShipCandidate, type DeliveryLine, type DeliveryDoc } from "./api/delivery";
export { addStationQty, type AddTarget } from "./api/station-add";
export type { FloorPlan, FloorJob } from "./api/route-floor";
export { hashReconcile, type ReconcileInput, type ReconcileLine, type ReconcileResult } from "./api/hash-reconcile";
export { shipHashJobs, type ShipHashJobs } from "./api/ship-hash-recon";
export { hashNoteMerge, hashNoteMergeLog, hashNoteMergeUndo, type NoteMergeLine, type NoteMergeEntry, type NoteMergeResult } from "./api/hash-note-merge";
export { listHashExport, exportHash, downloadHashBatch, markHashSent, resendHashNote, setLogisticsBotHashScope, hashSyncStatus, createHashToken, setHashSyncMode, setHashGuardMode, type HashRow, type HashExportView, type HashFile, type HashSyncStatus } from "./api/hash-export";
export { previewHashFile, downloadHashFile, type HashFilePreview, type HashFileDownload } from "./api/hash-file-preview";
export type { HashFileField, HashFileGap, HashFileGapCode } from "@/lib/mes/rules/hash-file-preview";
export { previewHashAgents, applyHashAgents, type HashAgent, type HashAgentRow, type HashAgentsPreview } from "./api/hash-agents";
export { hashAsk, hashWait, hashInfo, hashRepeat, hashInterpret, hashCustomerNames, hashAgentNames, hashLearnedShapes, hashAskLog, hashLogAsk, hashPairApprove, type HashReply, type HashInfo, type HashInterpretResult, type HashLearnedShape, type HashAskRow, type AskVia } from "./api/hash-query";
export { setDeliveryDate, todayInIsrael } from "./api/delivery-desk";
export { deliveryMailInfo, saveNoteMails, sendDeliveryMail, type NoteMailInfo } from "./api/delivery-mail";
export { deliveryPdf, type DeliveryPdf } from "./api/delivery-pdf";
export { notesMailInfo, sendNotesMail, type NotesMailGroup, type NotesMailInfo } from "./api/notes-mail";
export { cocDraft, saveCocFacts, readCocDocument, issueCoc, issuedCoc, setMemberSignature, setPlantStamp, plantStamp, type CocDraftView, type CocIssuedRow, type CocFactsInput } from "./api/coc";
export { previewSheet, combineSheet, type SheetSnapshot } from "./api/sheet";
export { listMailboxes, connectMailbox, testMailbox, disconnectMailbox, scanMailboxNow, setMailApprover, listProposals, approveProposal, rejectProposal, releaseDuplicate, intakeAutoClose, intakeBotKey, intakeTriageMode, intakeItemMemory, intakeModelChoice, intakeNoticesKey, undoTriage, intakeLearningCapture, intakeLearningReport, rereadProposal, mailLog, listIgnore, addIgnore, removeIgnore, myReminders, doneReminder, type MailboxCard, type ProposalCard, type ReminderCard, rejectProposals, type BulkRejectMode, type BulkRejectResult, type QueueRecheck, hashCheckProposal, recheckQueue, queueSettings, intakeCostReport } from "./api/mail";
export type { CancelEvent } from "./api/order-cancel-log";
export { searchJobs, exportJobs, jobFacets, getJobCard, setCustomerOrderNo, addTraitLater, JOB_KIND_LABEL, JOB_PAGE, type JobFilters, type CancelInfo, type JobRow, type JobKind, type JobRel, type JobCard, type CardMove, type SheetLayout } from "./api/lookup";
export { searchDeliveries, deliveryFacets, exportDeliveries, getDeliveryDesk, previewCancel, cancelDeliveries, setDeliveryNote, logDeliveryPrint, PAGE_SIZE as DELIVERY_PAGE_SIZE, type DeliveryFilters, type DeliveryRow, type DeliverySearch, type DeliveryExportLine, type DeliveryDesk, type DeskLine, type DeskMove, type DeskEvent, type CancelPreview, type CancelPreviewDoc } from "./api/delivery-desk";
export { resolvePack, getPackCheck, savePackData, type PackCheck, type MasterPack } from "./api/master-pack";
export type { PackAsk, PackScope, PackOption, PackCopyAsk, PackCopyOption } from "./api/dot-defaults";
export { passPrepress, prepressTool, type PrepressView, type FoilInfo, type HeadInfo, type ToolState } from "./api/prepress";
export { previewDieLocations, applyDieLocations, answerDieLocation, type LocationPreview } from "./api/die-locations";
export { getDieAsks, answerDieKnife, answerDieLocationAtStation, type DieAsks, type KnifeAsk, type LocationAsk } from "./api/die-asks";
export { roleHome, floorStats, todayDot, type HomeSection, type HomeStat, type HomeLine } from "./api/home";
export { jobPantones, savePantoneUsage, pantoneShares, listPantones, getPantone, savePantone, setOurFormula, returnPantones, readPantonePhoto, type PantoneCard, type PantoneMove, type JobPantone, type PantoneLegacyUse, syncLegacyPantoneUses, type LegacyPantoneUse } from "./api/pantones";
export { listDies, dieDetail, saveDie, addDie, orderedDies, dismissDie, type OrderedDie, scrapList, scrapDies, planDieScrap, restoreDie, renewKnives, setDieSheetLimit, waitingForDie, linkDie, orderDie, diesBotView, createDiesBotKey, revokeDiesBotKey, type DiesBotView, type DieRow, type DieDetail, type DieWait, type LocationQuestion } from "./api/dies";
export { suggestJobDies, type DieMatch } from "./api/die-suggest";
export { listQueue, getStation, startSetup, stationWorkers, startRun, setQty, reportScrap, clearRun, finishStep, findScannedJob, type QueueRow, type StationView } from "./api/station";
export { liveBoard, saveStationOrder, liveStations, type LiveCard, type LiveStation } from "./api/live";
export { cancelSplit, previewCancelSplit, type SplitPreview } from "./api/cancel-split";
export { searchWos, updateOrderNo, deleteWo, getInquiry, undoMovement, previewUndo, previewUnmerge, unmergePallet, MOVE_LABEL, type UndoPreview, type UndoStep, loadChart, printedList, listWorkOrders, type SearchHit, type InquiryChild, type InquiryMove, type Inquiry, type LoadRow } from "./api/inquiry";
export { getMySubscription, requestUpgrade, listPlatformPlants, savePackage, setPlantSubscription, listSubscriptionLog, type MySubscription, type PlatformPlant, type PackageRow, type SubLogRow, type SubAction } from "./api/subscription";
export { listPeople, createOperator, setGrants, setMemberAgent, setMemberPartner, type HashAgentRef, resetPassword, createMachine, updateMachine, type Person, setMemberRole, setMemberRoles, setMyLang, setLoginLang, renameMember, setRecoveryReceiver, removeMember } from "./api/people";
export { getWorkHours, saveWorkHours, answerBreak } from "./api/machine-break";
export { listStageSetup, createStage, updateStage, reorderStages, setStageActive, deleteStage, setMachinePartner, type StageCard, type StageMachine, type StageSetup } from "./api/stages";
export { gmailStatus, connectGmail, disconnectGmail, pullGmailNow, mailFile, listFilteredMail, markMissedOrder, listMailRules, saveMailRule, reenableMailRule, mailRuleHistory, type GmailStatus, type FilteredMail, type MailRuleRow, type MailRuleVersion } from "./api/gmail";
export { regatePreview, type RegatePreview } from "./api/mail-regate";
export { removeDraft, type RemoveMode } from "./api/remove-draft";
export { listTasks, taskBadge, saveTask, setTaskStatus, deleteTask, listTaskRules, saveTaskRule, syncTaskRules, type TaskCard, type TaskRule } from "./api/tasks";
export { findMaterialItem, handleItemTypo, lockItemForMaterial, listMaterials, requestMaterial, resendMaterial, type StationMaterial, type MaterialRequest, type MaterialsView } from "./api/materials";
export { listCompareSources, compareMailOrder, compareUploadedOrder, type CompareSource, type OrderFormatRow } from "./api/ai-compare";
export { sendScanToOffice, reopenScanDraft, mySupplierNotes, supplierNoteView, supplierSign, supplierSignFile, supplierSignPaper, supplierPending, type SupplierNote, type SupplierNoteView, type SupplierPending } from "./api/supplier-notes";
export { scanCarton, removeScanCarton, type CartonReply } from "./api/ship-cartons";
export { listExtShipments, planExtShipment, setExtShipmentStatus, setPartnerShip, type ExtShipmentView } from "./api/ext-shipments";
export { listExtSection, routeExt, extSummary, extFixInfo, correctExtRoute, type ExtRow, type ExtSection, type ExtDestination, type ExtFixAlloc, type ExtFixedWhy } from "./api/ext-route";
export { reopenPallet, fixClosedReport, type FixReportRow, type ReopenResult } from "./api/pallet-reopen";
export { getScanDrafts, scanPallet, removeScanPallet, cancelScanDraft, confirmScanDraft, removeDraftItem, samePallet, palletName, type DraftPallet, type ScanDraft, type ScanRow, type ScanReply, type ConfirmReply, type PalletClaim, palletClaimOf } from "./api/ship-scan";
export { backupStatus, setRestorePassword, restoreBackup, BACKUP_REPO, BACKUP_KEEP, type BackupRun, type BackupCopy, type BackupStatus, type BackupRestore } from "./api/backups";
export { getAgentVersions } from "./api/ops";
export { erpImportAvailable, erpReadStart, erpReadPoll, type ErpAvailability, type ErpReadPoll } from "./api/erp-import";
export { getServersScreen, getServerDuty, startServerDrill, completeFullBackup, type DutyScreen, getDownloads, createServerCode, disconnectServer, sendServerCommand, setServerPrintOwner, type Downloads, type ServerDownload, type ServersScreen, type ServerView } from "./api/servers";
export { listPartners, savePartner, setPartnerActive, listRouteMails, routeOneMail, reviewRoute, type PartnerRow, type RouteMail, type RouteResult, type RouteOrder } from "./api/partners";
export { listMailCatalog, correctMailCatalog, type MailCatalogView } from "./api/mail-catalog";
export { intakeReport, intakeAccuracy, intakeInbox, type IntakeReport } from "./api/intake-digest";
export { intakeRuleAct, intakeRulesMode } from "./api/intake-rules";
export { editShipTo } from "./api/ship-to-edit";
// מפעלי ניסיון (מודול trial_demo, src/modules/trial_demo): פני ה־API נשארים כאן כדי שכל מי שקורא ל־api.startTrial / api.trialState ימשיך כמו קודם. שקע מתועד ב־src/modules/registry.ts
export { listPartnerConnectors, claimRemotePrinter, revokePartnerConnector, myConnectors, claimMyConnector, type PartnerConnector, type PartnerConnectors, type RemotePrinterCard } from "./api/partner-printers";
export { trialJob, trialStart, trialReport, trialPutBack, type TrialJobView, type TrialJobPart, type TrialJobMove, type TrialReportAnswer } from "@/modules/trial_demo/api-floor";
export { costReport, saveUnitPrice, snapshotStorage, importUsage, type CostReport, type ProviderImport } from "./api/costs";
export { createInvite, listInvites, revokeInvite, checkInvite, type InviteView } from "./api/invites";
export { startOnboarding, createPendingPlant, startServerState, startPairCode, sendServerToIT, type StartServerView, verifyOnboardingEmail, resendOnboardingVerify, onboardingState, saveOnboardingStep, finishOnboarding, pilotChecklist, type StartState, type LoginCard, type PilotChecklist } from "./api/onboarding";
export { startTrial, verifyTrialEmail, resendTrialVerify, deleteMyTrial, trialState, saveTrialMachines, saveTrialLang, saveTrialProfile, requestTrialCall, trialPackPhoto, trialAtlas, trialPackBox, useTrialPhotoReader, saveTrialQuote, confirmTrialOrder, listTrialPlants, type TrialState, type TrialQuoteRow, type TrialJobRow, type TrialPlantRow, type TrialPackAnswer, type TrialAtlasStyle } from "@/modules/trial_demo/api";
export { setItemAux, listAuxWaiting, chargeAuxNow, type AuxWaiting } from "./api/aux-items";
export { myShortcuts, saveShortcuts, resetShortcuts, type MyShortcuts } from "./api/home-shortcuts";
export { jobFlow, mainJobOf } from "./api/job-flow";
export { jobWhereNow } from "./api/where-now";
export { setDeliveryMethod, type SetDeliveryMethodResult } from "./api/delivery-method";
export { applyCustomerDeliveryMethod, setCustomerDeliveryDefault, type ApplyCustomerMethodResult } from "./api/customer-delivery";
export { setSupplyMode } from "./api/supply-mode";
export { cancelCalloff, computeSuggestions, createCalloff, createDirectCalloff, decideSuggestions, revertMigration, saveStockProgram, setPalletLocation, setStockBotScope, stockBotScope, stockCounts, stockCsvExport, stockView, stockBalanceView, createStockBuild, calloffForOrder, type StockBalanceView } from "./api/stock-calloff";
export { createTruckTask, cancelTruckTask } from "./api/truck-tasks";
export { warehouseDayView, scanOntoTruck, ownerDayView, dispatchMapView, ownerOrderSearch, pickupPick, pickupIssue, type OwnerOrderJob, type WarehouseDay, type WarehouseTruck, type LoadRow as TruckLoadRow, type ScanOntoTruck, type OwnerDay } from "./api/mobile";
export { supportStatus, supportPanel, supportSeen, askSupport, openSupportIssue, reportSupportEvent, platformIssues, platformIssue, answerIssue, resolveIssue, type SupportStatus, type MyIssue, type SupportMessage, type AskReply, type PlatformIssueRow } from "./api/support";
export { plantProfileGet, plantProfileSave, type PlantProfileView } from "./api/plant-profile";
