package com.bulkimart.delivery.referral

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

/** Registers [InstallReferrerModule] (added manually in MainApplication; not autolinked). Same pattern as ../otp. */
class InstallReferrerPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    if (name == InstallReferrerModule.NAME) InstallReferrerModule(reactContext) else null

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider = ReactModuleInfoProvider {
    mapOf(
      InstallReferrerModule.NAME to ReactModuleInfo(
        InstallReferrerModule.NAME,
        InstallReferrerModule::class.java.name,
        false, // canOverrideExistingModule
        false, // needsEagerInit
        false, // isCxxModule
        false, // isTurboModule (legacy module via the New Architecture interop layer)
      ),
    )
  }
}
