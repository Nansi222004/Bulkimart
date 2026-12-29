package com.bulkimart.delivery

import com.bulkimart.delivery.referral.InstallReferrerPackage
import android.app.Application
import com.facebook.react.common.assets.ReactFontManager
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.bulkimart.delivery.otp.OtpAutofillPackage
import com.bulkimart.delivery.alert.OrderAlertModule
import com.bulkimart.delivery.alert.OrderAlertPackage
import com.bulkimart.delivery.location.TripLocationPackage
import com.bulkimart.delivery.location.TripLocationService
import com.bulkimart.delivery.duty.AppVisibility
import com.bulkimart.delivery.duty.DutySetupPackage
import com.bulkimart.delivery.update.InAppUpdatePackage

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // Packages that cannot be autolinked yet can be added manually here, for example:
          // add(MyReactNativePackage())
          // Phone Number Hint + SMS Retriever OTP autofill (local module, see ./otp).
          add(OtpAutofillPackage())
          // Google Play install referrer: fills in a Refer & Earn code from the invite link (local module, see ./referral).
          add(InstallReferrerPackage())
          // Ringing for new offers + the "New order offers" notification channel (local module, see ./alert).
          add(OrderAlertPackage())
          // Live trip location while the app is in the background (local module, see ./location).
          add(TripLocationPackage())
          // Go-on-duty phone checks: draw over apps, battery, autostart (local module, see ./duty).
          add(DutySetupPackage())
          // Google Play In-App Updates (local module, see ./update).
          add(InAppUpdatePackage())
        },
    )
  }

  override fun onCreate() {
    super.onCreate()
    // Bundled Inter: phone font themes (e.g. handwriting fonts) must not restyle the app.
    ReactFontManager.getInstance().addCustomFont(this, "Inter", R.font.xml_inter)
    // Created at every start (no-op once it exists) so offer pushes ring even before the app is opened again.
    OrderAlertModule.ensureChannel(this)
    TripLocationService.ensureChannel(this)
    // Lets the on-duty service show the floating bubble only while the app is minimised.
    registerActivityLifecycleCallbacks(AppVisibility)
    loadReactNative(this)
  }
}
