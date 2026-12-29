package com.Bulkimart.user
import com.Bulkimart.user.referral.InstallReferrerPackage
import com.facebook.react.common.assets.ReactFontManager

import android.app.Application
import android.content.res.Configuration

import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.ReactPackage
import com.facebook.react.ReactHost
import com.facebook.react.common.ReleaseLevel
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint

import expo.modules.ApplicationLifecycleDispatcher
import expo.modules.ExpoReactHostFactory
import com.Bulkimart.user.otp.OtpAutofillPackage
import com.Bulkimart.user.update.InAppUpdatePackage

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    ExpoReactHostFactory.getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // Packages that cannot be autolinked yet can be added manually here, for example:
          // add(MyReactNativePackage())
          // Phone Number Hint + SMS Retriever OTP autofill (local module, see ./otp).
          add(OtpAutofillPackage())
          // Google Play install referrer: fills in a Refer & Earn code from the invite link (local module, see ./referral).
          add(InstallReferrerPackage())
          // Google Play In-App Updates (local module, see ./update).
          add(InAppUpdatePackage())
        }
    )
  }

  override fun onCreate() {
    super.onCreate()
    // @generated begin xml-fonts-init - expo prebuild (DO NOT MODIFY) sync-1beb50fb9a084c05e8e242fa3d1156b2152cc4bc
    ReactFontManager.getInstance().addCustomFont(this, "Outfit", R.font.xml_outfit)
    ReactFontManager.getInstance().addCustomFont(this, "Inter", R.font.xml_inter)
    // @generated end xml-fonts-init
    DefaultNewArchitectureEntryPoint.releaseLevel = try {
      ReleaseLevel.valueOf(BuildConfig.REACT_NATIVE_RELEASE_LEVEL.uppercase())
    } catch (e: IllegalArgumentException) {
      ReleaseLevel.STABLE
    }
    loadReactNative(this)
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    ApplicationLifecycleDispatcher.onConfigurationChanged(this, newConfig)
  }
}
