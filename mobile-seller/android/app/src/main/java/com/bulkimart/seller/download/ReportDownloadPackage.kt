package com.bulkimart.seller.download

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

/** Registers [ReportDownloadModule] (added manually in MainApplication; not autolinked). Same pattern as ../location. */
class ReportDownloadPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    if (name == ReportDownloadModule.NAME) ReportDownloadModule(reactContext) else null

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider = ReactModuleInfoProvider {
    mapOf(
      ReportDownloadModule.NAME to ReactModuleInfo(
        ReportDownloadModule.NAME,
        ReportDownloadModule::class.java.name,
        false, // canOverrideExistingModule
        false, // needsEagerInit
        false, // isCxxModule
        false, // isTurboModule (legacy module via the New Architecture interop layer)
      ),
    )
  }
}
