// Host and Client use the same closed vocabulary. Imported by Host without React or a locale service.
export const installReasons = {
  "force-install": "forcedPluginHint",
  "invalid-request": "invalidPluginRequest",
  "stale-operation": "permissionsChangedRefreshAndTryAgain",
  "runtime-unavailable": "platformUnavailableTryAgainLater",
  "receipt-pending": "workspaceActionRecordedRetryToSyncThe",
  "local-changed": "localPluginChanged",
  "personal-conflict": "aPersonalPluginWithThisNameCannot",
  "native-failed": "theNativePluginManagerCouldNotApply",
  "archive-integrity": "artifactSizeOrDigestMismatchDownloadIt",
  "outcome-unknown": "noResponseFromDSHRetryingWillCheck",
  restored: "updateFailedPreviousVersionRestored",
  "restore-failed": "updateAndRecoveryFailedCheckPermissionsAnd",
  "restore-pending": "changesToRestoreThePreviousVersionHave",
  busy: "anotherPluginOperationIsRunningTryAgain",
  "restart-required": "changesArePendingRestartTheWorkspaceManually",
  "reconcile-required": "retryTheLastOperationToVerifyIts",
  "operation-conflict": "pluginOperationConflict",
  "version-unavailable": "versionUnlistedOrUnavailableRefreshTheCatalog",
  "identity-unavailable": "pluginIdentityUnavailable",
  "identity-mismatch": "workspaceIdentityChangedReopenThisPage",
  "workspace-denied": "workspaceAccessExpiredReopenTheWorkspace",
  "not-managed": "pluginNotManaged",
  "operation-failed": "noSuccessReceiptReceivedTryAgain",
};

export const inspectionReasons = {
  "unsafe-file": "linksSpecialFilesOrOversizedFilesFound",
  "unknown-project": "cannotReadSourceCheckThatTheProject",
  "source-changed": "projectFilesChangedCheckAgain",
  "pack-failed": "cannotCreatePackageCheckThePublishSettings",
  "sensitive-file": "removeSecretConfigurationFromTheProjectAnd",
  "missing-entry": "buildEntryMissingBuildTheProjectIn",
  "install-script": "installScriptsAreRequiredProvideAPrebuilt",
  "open-dependency": "runtimeDependenciesOrModuleLoadingFailedDistribution",
  "dsh-version": "declareAnEnginesDshRangeThatIncludes",
  reserved: "packageNameOrConfigurationEntryReservedBy",
  manifest: "invalidNativeBundleDeclarationOrDependencyList",
  "archive-limit": "projectExceedsTheArchiveInspectionLimit",
  "archive-path": "pluginArchivePath",
  "archive-type": "pluginArchiveType",
  "invalid-archive": "pluginArchiveInvalid",
  "limits-unavailable": "pluginLimitsUnavailable",
};

export const submissionReasons = {
  "draft-in-use": "submissionDraftInUse",
  "draft-submitting": "submissionDraftSubmitting",
  "workspace-denied": "workspaceAccessExpiredReopenTheWorkspace",
  "existing-target-required": "thisPackageIsAlreadyRegisteredSwitchTo",
  "package-target-mismatch": "theBundlePackageNameDiffersFromThe",
  "maintainer-required": "thisPackageIsRegisteredAndYouDo",
  "submission-denied": "youCannotSubmitThisPlugin",
  "package-already-registered": "thisPackageIsAlreadyRegisteredSwitchTo",
  "package-name-changed": "theBundlePackageNameDiffersFromThe",
  "version-not-new": "versionMustExceedTheHighestPublishedVersion",
  "artifact-changed": "pluginArtifactChanged",
  "archive-mismatch": "pluginArtifactChanged",
  "archive-metadata-invalid": "pluginArchiveInvalid",
  "invalid-package": "pluginArchiveInvalid",
  "invalid-intent": "pluginInvalidIntent",
  "invalid-source-code": "pluginInvalidSource",
  "invalid-revision": "pluginSubmissionChanged",
  "submission-changed": "pluginSubmissionChanged",
  "submission-conflict": "pluginSubmissionChanged",
  "submission-not-found": "submissionUnavailableHistoryRefreshed",
  "resource-unavailable": "removedOrInaccessibleToThisWorkspace",
  "version-unavailable": "versionUnlistedOrUnavailableRefreshTheCatalog",
  "resource-revision-changed": "pluginSubmissionChanged",
  "metadata-too-large": "workspaceInputTooLarge",
  "idempotency-conflict": "pluginOperationConflict",
  "operation-conflict": "pluginOperationConflict",
  "upload-already-claimed": "pluginUploadPending",
  "upload-in-progress": "pluginUploadPending",
  "upload-unconfirmed": "pluginUploadPending",
  "upload-incomplete": "pluginUploadIncomplete",
  "upload-token-invalid": "pluginUploadExpired",
  "upload-proof-invalid": "pluginUploadExpired",
  "upload-not-found": "pluginUploadExpired",
  "upload-closed": "pluginUploadExpired",
  "upload-expired": "uploadIntentExpiredConfirmAgain",
  "intent-unavailable": "pluginIntentUnavailable",
  "artifact-unavailable": "pluginArtifactUnavailable",
  "proof-unavailable": "pluginUploadPending",
  "storage-unavailable": "pluginStorageUnavailable",
  "submission-service-unavailable": "pluginServiceUnavailable",
  "runtime-unavailable": "platformUnavailableTryAgainLater",
  "invalid-request": "invalidPluginRequest",
  busy: "anotherPluginOperationIsRunningTryAgain",
};

export function reasonKey(table, code) {
  return typeof code === "string" && Object.hasOwn(table, code) ? table[code] : undefined;
}

/** Normalize only validated platform codes. Unrecognized codes cannot become RPC diagnoses. */
export function pluginReason(code) {
  if (typeof code !== "string") return;
  const reason = code.toLowerCase().replaceAll("_", "-");
  if (reasonKey(inspectionReasons, reason) || reasonKey(submissionReasons, reason)) return reason;
}
