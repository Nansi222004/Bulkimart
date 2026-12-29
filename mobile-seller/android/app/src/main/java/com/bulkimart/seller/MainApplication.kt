package com.bulkimart.seller

import com.bulkimart.seller.referral.InstallReferrerPackage
import android.app.Application
import com.facebook.react.common.assets.ReactFontManager
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.bulkimart.seller.otp.OtpAutofillPackage
import com.bulkimart.seller.alert.OrderAlertModule
import com.bulkimart.seller.alert.OrderAlertPackage
import com.bulkimart.seller.location.StoreLocationPackage
import com.bulkimart.seller.download.ReportDownloadPackage
import com.bulkimart.seller.update.InAppUpdatePackage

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
          // Ringing for new Quick Commerce orders + the "Quick Commerce orders" channel (local module, see ./alert).
          add(OrderAlertPackage())
          // One fused location fix for "Use my current location" (local module, see ./location).
          add(StoreLocationPackage())
          // Saves report CSVs to Downloads inside the app, no browser (local module, see ./download).
          add(ReportDownloadPackage())
          // Google Play In-App Updates (local module, see ./update).
          add(InAppUpdatePackage())
        },
    )
  }

  override fun onCreate() {
    super.onCreate()
    // Bundled Inter: phone font themes (e.g. handwriting fonts) must not restyle the app.
    ReactFontManager.getInstance().addCustomFont(this, "Inter", R.font.xml_inter)
    // Created at every start (no-op once it exists) so Quick Commerce order pushes ring even with the app closed.
    OrderAlertModule.ensureChannel(this)
    loadReactNative(this)
  }
}
