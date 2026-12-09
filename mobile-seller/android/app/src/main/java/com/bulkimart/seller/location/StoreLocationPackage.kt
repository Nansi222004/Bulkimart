package com.bulkimart.seller.location

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

/** Registers [StoreLocationModule] (added manually in MainApplication; not autolinked). Same pattern as ../otp and ../alert. */
class StoreLocationPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    if (name == StoreLocationModule.NAME) StoreLocationModule(reactContext) else null

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider = ReactModuleInfoProvider {
    mapOf(
      StoreLocationModule.NAME to ReactModuleInfo(
        StoreLocationModule.NAME,
        StoreLocationModule::class.java.name,
        false, // canOverrideExistingModule
        false, // needsEagerInit
        false, // isCxxModule
        false, // isTurboModule (legacy module via the New Architecture interop layer)
      ),
    )
  }
}
