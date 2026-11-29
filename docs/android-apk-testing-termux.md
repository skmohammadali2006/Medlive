# Build and test Medlive Android APKs from Termux

This guide builds two independent APKs:

- Medlive patient app, package ID `com.medlive.patient`
- Medlive Care doctor app, package ID `com.medlive.care`

## Important: where the build runs

Termux can clone the repository, prepare the environment file, connect to a build machine, copy APKs to your phone and install/test them.

For this Dioxus project, do not rely on compiling the Dioxus CLI and bundler directly inside Termux as the primary path. Dioxus' documented Android build setup uses the Android SDK, command-line tools, NDK and Rust Android targets. Dioxus' bundler depends on Tauri bundler, and a known open Termux/Android host-target bug causes the Tauri bundler to fail when compiled natively for Termux. Use an Ubuntu x86-64 build machine, WSL2 Ubuntu or a Linux VM for the reliable build. Termux remains your control terminal and test device.

## 1. Install Termux

Install Termux from one official distribution source, such as F-Droid or the Termux GitHub Releases. Do not mix F-Droid and GitHub-signed Termux add-ons because their signing keys differ.

Open Termux and run:

~~~bash
pkg update && pkg upgrade -y
pkg install -y git openssh tmux rsync unzip zip coreutils findutils
termux-setup-storage
~~~

Grant storage access when Android asks. This makes shared storage available under `~/storage/`.

## 2. Clone the Medlive repository

Use the implementation branch, not the placeholder main branch:

~~~bash
cd ~
git clone https://github.com/skmohammadali786/Medlive.git
cd Medlive
git fetch origin
git switch feat/medlive-language-payments-dispatch
git pull --ff-only origin feat/medlive-language-payments-dispatch
~~~

Confirm your branch and latest commit:

~~~bash
git branch --show-current
git log -1 --oneline
~~~

Expected branch:

~~~text
feat/medlive-language-payments-dispatch
~~~

## 3. Prepare app configuration

At the repository root:

~~~bash
cp .env.example .env
nano .env
~~~

The file contains only public client configuration:

- `MEDLIVE_SUPABASE_URL`
- `MEDLIVE_SUPABASE_PUBLISHABLE_KEY`
- `MEDLIVE_DOCTOR_SUPABASE_URL`
- `MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY`

Use the correct values for your two Supabase projects. The Doctor project values are used by Medlive Care and by the patient app's Doctor directory/consultation broker.

Do not put any of the following in this file:

- Supabase service-role keys
- Cloudflare R2 secret keys
- Cloudflare TURN API tokens
- `MEDLIVE_PAYMENT_ADMIN_TOKEN`
- `MEDLIVE_PAYOUT_ADMIN_TOKEN`
- Any bank password, UPI PIN or OTP

The root `.env` is ignored by Git. Keep it private. The UPI receiving VPA and admin review tokens belong only in the Doctor project's Edge Function secrets, as documented in `upi-and-doctor-payouts-setup.md`.

## 4. Choose a Linux build machine

The recommended host is Ubuntu 22.04 or 24.04 on x86-64. It can be:

- Your own PC running Ubuntu.
- Windows with WSL2 Ubuntu.
- A Linux VM or remote build server.

From Termux, connect to that machine:

~~~bash
ssh your-user@YOUR_BUILD_HOST
~~~

On the Ubuntu build host, install the general dependencies:

~~~bash
sudo apt update
sudo apt install -y build-essential clang cmake curl git pkg-config unzip zip   openjdk-17-jdk libssl-dev
~~~

Install Rust with rustup, then reopen the shell or load the Cargo environment:

~~~bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
. "$HOME/.cargo/env"
rustup toolchain install stable
rustup default stable
~~~

Install the Android target used by current 64-bit phones:

~~~bash
rustup target add aarch64-linux-android
~~~

For older devices or emulator images, add the relevant targets too:

~~~bash
rustup target add armv7-linux-androideabi i686-linux-android x86_64-linux-android
~~~

Install Dioxus CLI 0.7.4, matching the Dioxus version pinned by this repository:

~~~bash
cargo install dioxus-cli --version 0.7.4 --locked
dx --version
dx doctor
~~~

If the pinned CLI version is unavailable for your host, stop and check the Dioxus release notes before installing a different major/minor CLI. Do not blindly update the project's pinned Dioxus crates.

## 5. Install Android SDK and NDK on the Linux host

Install Android Studio and use SDK Manager, or install the Android command-line tools and use `sdkmanager`.

Install at least:

- Android SDK Platform 34 or newer.
- Android SDK Build-Tools.
- Android SDK Platform-Tools.
- Android NDK side by side.
- CMake.

Dioxus requires the SDK, command-line tools, NDK and CMake for Android bundling. Use NDK r28 or newer where possible because newer Android releases support 16 KB memory-page devices, and older NDK builds may produce native libraries with 4 KB alignment.

Set paths in the build user's shell profile. Adjust the NDK folder to the version actually installed:

~~~bash
export JAVA_HOME="/usr/lib/jvm/java-17-openjdk-amd64"
export ANDROID_HOME="$HOME/Android/Sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export NDK_HOME="$ANDROID_HOME/ndk/29.0.14206865"
export PATH="$PATH:$HOME/.cargo/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin"
~~~

Load the profile and verify:

~~~bash
source ~/.bashrc
java -version
rustc --version
cargo --version
dx --version
sdkmanager --list_installed
test -d "$NDK_HOME" && echo "NDK found"
~~~

If your NDK version differs, update `NDK_HOME` to the exact installed directory. Do not copy the example version blindly.

## 6. Transfer the source to the build host

The simple option is to clone the repository on the build host and checkout the same branch:

~~~bash
git clone https://github.com/skmohammadali786/Medlive.git
cd Medlive
git fetch origin
git switch feat/medlive-language-payments-dispatch
git pull --ff-only origin feat/medlive-language-payments-dispatch
cp .env.example .env
nano .env
~~~

Copy the correct four public Supabase values into the build host's `.env`. Never copy any server secrets into it.

If the `.env` is already configured in Termux and you choose to transfer it over SSH, use a private channel and do not upload it to GitHub:

~~~bash
scp ~/Medlive/.env your-user@YOUR_BUILD_HOST:~/Medlive/.env
~~~

## 7. Check the code before bundling

Run from the repository root on the Linux build host:

~~~bash
cargo fmt --all --check
cargo check --workspace
cargo test --workspace
~~~

Do not proceed to APK testing if these checks fail. Save the full terminal output. The branch also needs the SQL migrations and Edge Functions deployed before the UPI/payment integration can work live.

## 8. Build the Medlive patient APK

From the Linux build host:

~~~bash
cd ~/Medlive/apps/medlive
dx bundle --android --release --package-types apk --target aarch64-linux-android
~~~

This requests an Android release bundle for a 64-bit ARM phone.

## 9. Build the Medlive Care doctor APK

~~~bash
cd ~/Medlive/apps/medlive-care
dx bundle --android --release --package-types apk --target aarch64-linux-android
~~~

The package IDs are separate, so both apps can be installed on the same test phone.

## 10. Find the generated APK files

The exact output directory can vary by Dioxus CLI version. Search rather than assuming a fixed path:

~~~bash
cd ~/Medlive
find target/dx -type f -name '*.apk' -print
~~~

Copy the two output paths shown by `find`. Rename copies clearly:

~~~bash
cp "/path/to/patient-output.apk" Medlive-patient.apk
cp "/path/to/doctor-output.apk" Medlive-care.apk
~~~

Check file size and hash:

~~~bash
ls -lh Medlive-patient.apk Medlive-care.apk
sha256sum Medlive-patient.apk Medlive-care.apk
~~~

## 11. Sign an APK if the bundle is unsigned

An Android APK must be signed to install. First check the signature:

~~~bash
$ANDROID_HOME/build-tools/35.0.0/apksigner verify --verbose Medlive-patient.apk
~~~

Use the installed Build-Tools directory if it is not 35.0.0.

If the command reports that the APK has no valid signature, create a test keystore once and keep it safe. Use the same key for future test updates:

~~~bash
keytool -genkeypair -v \
  -keystore medlive-test.jks \
  -alias medlive-test \
  -keyalg RSA -keysize 2048 -validity 10000
~~~

Align and sign each unsigned APK. Replace the Build-Tools path with your installed version:

~~~bash
BT="$ANDROID_HOME/build-tools/35.0.0"
"$BT/zipalign" -v -p 4 Medlive-patient.apk Medlive-patient-aligned.apk
"$BT/apksigner" sign --ks medlive-test.jks --out Medlive-patient-signed.apk Medlive-patient-aligned.apk
"$BT/apksigner" verify --verbose Medlive-patient-signed.apk

"$BT/zipalign" -v -p 4 Medlive-care.apk Medlive-care-aligned.apk
"$BT/apksigner" sign --ks medlive-test.jks --out Medlive-care-signed.apk Medlive-care-aligned.apk
"$BT/apksigner" verify --verbose Medlive-care-signed.apk
~~~

Keep the test keystore private. For future update installs, use the same keystore. If you lose it or sign with a different key, Android will not install the new APK as an update over the old one.

## 12. Copy APKs back to Termux

From Termux, use SCP to copy the files from your build host. Replace the path and username with your actual build host:

~~~bash
mkdir -p ~/storage/downloads/Medlive
scp your-user@YOUR_BUILD_HOST:~/Medlive/Medlive-patient-signed.apk ~/storage/downloads/Medlive/
scp your-user@YOUR_BUILD_HOST:~/Medlive/Medlive-care-signed.apk ~/storage/downloads/Medlive/
~~~

You can also copy APKs to shared storage with `cp` if you have already downloaded them into Termux.

## 13. Install both APKs on your phone

The easiest method:

1. Open Android Files or your file manager.
2. Open `Downloads/Medlive`.
3. Tap `Medlive-patient-signed.apk` and install it.
4. Repeat for `Medlive-care-signed.apk`.
5. Allow that file manager to install unknown apps when Android prompts you.

For command-line installation, install Android Platform Tools on a supported ADB host and use USB debugging or Android 11+ Wireless debugging. Android's Wireless debugging flow pairs the ADB host with a code shown by the phone, then uses a separate connection port.

~~~bash
adb pair PHONE_IP:PAIRING_PORT
adb connect PHONE_IP:CONNECTION_PORT
adb devices
adb install -r Medlive-patient-signed.apk
adb install -r Medlive-care-signed.apk
~~~

Run `adb pair` with the pairing port shown by the phone. Use the connection port shown on the Wireless debugging screen for `adb connect`. Both devices must be on the same network.

## 14. Test in this order

Use separate accounts:

- One patient account in Medlive.
- One verified doctor account in Medlive Care.

Test each item and write down the result, screenshot and exact error text.

### Patient app

1. Create an account and verify the email.
2. Select English, Hindi and Bengali before sign-in. Confirm auth pages respond to language changes.
3. Sign in, change language from the main header, navigate through every tab, close/reopen the app and sign in again. Confirm the saved language returns.
4. Complete the profile, edit it and sign out.
5. Search doctors by name and speciality. Test saved doctors and location permission.
6. Create a standard consultation. Confirm the QR shows the Medlive payee and exactly ₹200.
7. Scan and pay only when the receiving VPA is configured and the test payment has been approved by the operator. Submit the receipt UTR.
8. Confirm the patient sees a waiting-for-verification status. The app must not show payment as paid merely because a UTR was submitted.
9. After the operator verifies the real credit, refresh Activity. Confirm the doctor matching status changes.
10. Test a doctor decline and the 10-second timeout rotation.
11. Open consultation chat, send text and attachments, refresh messages and retry a failed send.
12. Start an audio call, mute/unmute, end the call and retry. Test with two physical devices.
13. Ask the doctor to issue a prescription. Refresh prescriptions, inspect medicine details, open the PDF and test the expiring link.
14. Upload/view/delete a health record.
15. Test emergency request. For immediate danger, use India's emergency number 112 rather than waiting in Medlive.

### Doctor app

1. Create or sign in to a doctor account.
2. Complete profile and upload credentials.
3. Confirm an unverified doctor cannot switch online.
4. After admin verification, go online and confirm a patient offer appears.
5. Accept an offer within ten seconds. Try accepting after expiry and confirm it is rejected.
6. Decline an offer and confirm the dispatcher moves it to the next doctor.
7. Mark care started, check audio calling and chat.
8. Save a clinical note.
9. Create a prescription draft, issue the PDF and confirm the patient can retrieve it.
10. Complete the consultation only after ending the call.
11. Refresh earnings, check the ledger and verify the ₹190 entitlement appears only after the applicable payment/consultation state is met.
12. Submit a UPI withdrawal request and an offline bank withdrawal request. Confirm the amount is within the available balance.
13. Verify a pending request reduces available balance. After the payout operator marks it rejected, confirm the reservation is released. After a real transfer is made and the UTR is recorded, confirm the paid ledger entry appears once.

## 15. Capture logs when something fails

With a connected ADB host:

~~~bash
adb logcat -c
adb logcat -v time > medlive-device-log.txt
~~~

Reproduce one issue, stop log capture with Ctrl+C, and note the time and the app screen where it happened.

For Rust/Gradle bundling failures, send the complete build terminal output, not just the final error line. For app failures, send:

- App name: Medlive or Medlive Care.
- Screen and button tapped.
- Exact time and steps to reproduce.
- Screenshot or short screen recording.
- Relevant log section.
- Whether it happens on Wi-Fi, mobile data or both.

Remove email addresses, phone numbers, UPI IDs, transaction UTRs, access tokens and medical information before sharing logs publicly.

## 16. Direct on-device Termux build, experimental only

There are community ARM64 Android SDK/NDK packages, but they are not the standard Dioxus-supported setup. More importantly, native Termux uses Android's Bionic libc, and the Dioxus/Tauri bundler has a known Termux host-target compilation issue. PRoot Ubuntu alone does not automatically fix host-tool architecture or linker issues.

Do not spend time installing a large SDK/NDK stack on your phone until the remote Linux build succeeds. If you still want to experiment with a local ARM64 Termux toolchain, start with a tiny Dioxus Android test project and verify that the CLI, NDK host tools, Gradle, AAPT2, zipalign and apksigner all run before trying the full Medlive workspace.

## Release warning

These APKs are for internal testing only. The feature branch is not production-ready until the Rust checks pass, the Patient and Doctor SQL migrations are applied to the correct Supabase projects, Edge Functions and secrets are deployed, payment/payout operations are verified, and audio calls pass two-device testing. Do not merge to main or accept real patient payments merely because an APK installs.
