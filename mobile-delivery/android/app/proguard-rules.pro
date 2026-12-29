# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Add any project specific keep options here:

# OTP autofill native module (looked up by name from JS).
-keep class **.otp.OtpAutofill* { *; }

# Google Play In-App Updates native module (looked up by name from JS).
-keep class **.update.InAppUpdate* { *; }

# Razorpay checkout (joining fee), same as the seller and user apps.
-keep class com.razorpay.** { *; }
-dontwarn com.razorpay.**
