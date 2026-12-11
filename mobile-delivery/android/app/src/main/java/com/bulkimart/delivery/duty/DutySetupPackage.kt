package com.bulkimart.delivery.duty

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class DutySetupPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    if (name == DutySetupModule.NAME) DutySetupModule(reactContext) else null

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf(DutySetupModule.NAME to ReactModuleInfo(DutySetupModule.NAME, DutySetupModule::class.java.name, false, false, false, false))
  }
}
