// Copyright 2019-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

import CoreLocation
import Foundation
import Security
import Dispatch
import UIKit

private final class LocationRequestResult: @unchecked Sendable {
  let semaphore = DispatchSemaphore(value: 0)
  private let lock = NSLock()
  private var completed = false
  private var value: String?
  private var managerID: ObjectIdentifier?

  func setManagerID(_ id: ObjectIdentifier) {
    lock.lock()
    managerID = id
    lock.unlock()
  }

  func getManagerID() -> ObjectIdentifier? {
    lock.lock()
    defer { lock.unlock() }
    return managerID
  }

  func finish(_ result: String) {
    lock.lock()
    guard !completed else {
      lock.unlock()
      return
    }
    completed = true
    value = result
    lock.unlock()
    semaphore.signal()
  }

  func getValue() -> String? {
    lock.lock()
    defer { lock.unlock() }
    return value
  }
}

/**
 * Simplified GeolocationPlugin for Dioxus that works without Tauri dependencies.
 * This can be shared with Tauri plugins with minimal changes.
 */
@objc(GeolocationPlugin)
public class GeolocationPlugin: NSObject, CLLocationManagerDelegate, UIDocumentInteractionControllerDelegate {
  // CLLocationManager must be created and used on the main thread. The Rust
  // bridge waits on a worker thread, while this object receives native callbacks
  // on the main queue.
  private var locationManager: CLLocationManager?
  // A dedicated one-shot manager and callback per request prevent one
  // CLLocationManager update from being broadcast to concurrent callers.
  private var positionManagers: [ObjectIdentifier: CLLocationManager] = [:]
  private var positionCallbacks: [ObjectIdentifier: (String) -> Void] = [:]
  private var activeDocumentController: UIDocumentInteractionController?

  override init() {
    super.init()
  }

  /// Open HTTPS URLs in the system handler and authenticated decrypted data URLs
  /// in an iOS document preview. Plaintext is stored only in the app cache.
  @objc public func openDocument(_ documentUrl: String) -> Int32 {
    let clean = documentUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !clean.isEmpty, clean.utf8.count <= 30 * 1024 * 1024 else { return 0 }

    if let url = URL(string: clean), url.scheme?.lowercased() == "https",
       let host = url.host, !host.isEmpty {
      let launch = { UIApplication.shared.open(url, options: [:]) }
      if Thread.isMainThread {
        launch()
      } else {
        DispatchQueue.main.async(execute: launch)
      }
      return 1
    }

    let parts = clean.split(separator: ",", maxSplits: 1, omittingEmptySubsequences: false)
    guard parts.count == 2 else { return 0 }
    let metadata = String(parts[0].dropFirst(5))
    guard metadata.lowercased().hasSuffix(";base64") else { return 0 }
    let mimeType = metadata.components(separatedBy: ";").first?.lowercased() ?? ""
    guard ["application/pdf", "image/jpeg", "image/png"].contains(mimeType) else { return 0 }
    let encoded = String(parts[1])
    guard encoded.utf8.count <= 28 * 1024 * 1024,
          let bytes = Data(base64Encoded: encoded, options: .ignoreUnknownCharacters),
          !bytes.isEmpty, bytes.count <= 20 * 1024 * 1024,
          Self.documentBytesMatch(bytes, mimeType: mimeType) else {
      return 0
    }

    let fileExtension = mimeType == "application/pdf" ? "pdf" : (mimeType == "image/jpeg" ? "jpg" : "png")
    let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("medlive-documents", isDirectory: true)
    let fileURL = directory.appendingPathComponent(UUID().uuidString + "." + fileExtension)
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      for oldFile in (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? [] {
        try? FileManager.default.removeItem(at: oldFile)
      }
      try bytes.write(to: fileURL, options: .atomic)
    } catch {
      return 0
    }

    let present = {
      let controller = UIDocumentInteractionController(url: fileURL)
      controller.delegate = self
      self.activeDocumentController = controller
      if !controller.presentPreview(animated: true) {
        self.activeDocumentController = nil
        try? FileManager.default.removeItem(at: fileURL)
      }
    }
    if Thread.isMainThread {
      present()
    } else {
      DispatchQueue.main.async(execute: present)
    }
    return 1
  }

  @objc public func clearDocumentCache() -> Int32 {
    let clear = {
      self.activeDocumentController?.dismissPreview(animated: false)
      self.activeDocumentController = nil
      let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("medlive-documents", isDirectory: true)
      do {
        if FileManager.default.fileExists(atPath: directory.path) {
          try FileManager.default.removeItem(at: directory)
        }
        return Int32(1)
      } catch {
        return Int32(0)
      }
    }
    if Thread.isMainThread {
      return clear()
    }
    var result: Int32 = 0
    DispatchQueue.main.sync { result = clear() }
    return result
  }

  public func documentInteractionControllerViewControllerForPreview(
    _ controller: UIDocumentInteractionController
  ) -> UIViewController {
    let windows = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap { $0.windows }
    var current = windows.first(where: { $0.isKeyWindow })?.rootViewController
    while let presented = current?.presentedViewController { current = presented }
    if let navigation = current as? UINavigationController {
      current = navigation.visibleViewController
    } else if let tab = current as? UITabBarController {
      current = tab.selectedViewController
    }
    return current ?? UIViewController()
  }

  public func documentInteractionControllerDidEndPreview(
    _ controller: UIDocumentInteractionController
  ) {
    if let url = controller.url {
      try? FileManager.default.removeItem(at: url)
    }
    if activeDocumentController === controller {
      activeDocumentController = nil
    }
  }

  private static func documentBytesMatch(_ data: Data, mimeType: String) -> Bool {
    switch mimeType {
    case "application/pdf":
      return data.count >= 5 && data.prefix(5) == Data("%PDF-".utf8)
    case "image/jpeg":
      return data.count >= 3 && data.prefix(3) == Data([0xff, 0xd8, 0xff])
    case "image/png":
      return data.count >= 8 && data.prefix(8) == Data([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    default:
      return false
    }
  }

  private func locationManagerOnMainThread() -> CLLocationManager {
    precondition(Thread.isMainThread, "CLLocationManager must be accessed on the main thread")
    if let existing = locationManager { return existing }
    let manager = CLLocationManager()
    manager.delegate = self
    locationManager = manager
    return manager
  }


  // Supabase refresh credentials are stored in the iOS Keychain and scoped to
  // this device. They are not written to UserDefaults or an app document file.
  @objc public func readStoredSessionJson() -> String {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "com.medlive.auth.session.v1",
      kSecAttrAccount as String: "session",
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne
    ]
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    guard status == errSecSuccess, let data = result as? Data,
          let value = String(data: data, encoding: .utf8) else {
      return ""
    }
    return value
  }

  @objc public func saveStoredSessionJson(_ sessionJson: String) -> Int32 {
    guard !sessionJson.isEmpty, sessionJson.utf8.count <= 65536 else { return 0 }
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "com.medlive.auth.session.v1",
      kSecAttrAccount as String: "session"
    ]
    let newData = Data(sessionJson.utf8)
    let updated = SecItemUpdate(
      query as CFDictionary,
      [kSecValueData as String: newData] as CFDictionary
    )
    if updated == errSecSuccess {
      return 1
    }
    guard updated == errSecItemNotFound else {
      return 0
    }

    var attributes = query
    attributes[kSecValueData as String] = newData
    attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    return SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess ? 1 : 0
  }

  @objc public func clearStoredSession() -> Int32 {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "com.medlive.auth.session.v1",
      kSecAttrAccount as String: "session"
    ]
    let status = SecItemDelete(query as CFDictionary)
    return (status == errSecSuccess || status == errSecItemNotFound) ? 1 : 0
  }

  /**
   * Get current position as JSON string (called from ObjC/Rust)
   */
  @objc public func getCurrentPositionJson(_ optionsJson: String) -> String {
    guard !Thread.isMainThread else {
      return self.jsonError("Location request must run off the main thread.")
    }
    guard let optionsData = optionsJson.data(using: .utf8),
          let optionsDict = try? JSONSerialization.jsonObject(with: optionsData) as? [String: Any] else {
      return self.jsonError("Invalid location options.")
    }

    let enableHighAccuracy = optionsDict["enableHighAccuracy"] as? Bool ?? false
    let timeoutMs = optionsDict["timeout"] as? Double ?? 10000
    let maximumAgeMs = optionsDict["maximumAge"] as? Double ?? 0
    let timeoutSeconds = min(max(timeoutMs / 1000.0, 1.0), 60.0)
    let requestResult = LocationRequestResult()

    DispatchQueue.main.async {
      guard CLLocationManager.locationServicesEnabled() else {
        requestResult.finish(self.jsonError("Location services are disabled."))
        return
      }

      let authorization = CLLocationManager.authorizationStatus()
      guard authorization == .authorizedAlways || authorization == .authorizedWhenInUse else {
        requestResult.finish(self.jsonError("Location permission is not granted. Allow location access in Settings and try again."))
        return
      }

      // Cached readings are immutable snapshots and can be reused safely.
      if let cachedLocation = self.locationManagerOnMainThread().location {
        let ageMs = Date().timeIntervalSince(cachedLocation.timestamp) * 1000
        if maximumAgeMs > 0 && ageMs <= maximumAgeMs {
          requestResult.finish(self.convertLocationToJson(cachedLocation))
          return
        }
      }

      let manager = CLLocationManager()
      manager.delegate = self
      manager.desiredAccuracy = enableHighAccuracy ? kCLLocationAccuracyBest : kCLLocationAccuracyKilometer
      let key = ObjectIdentifier(manager)
      requestResult.setManagerID(key)
      self.positionManagers[key] = manager
      self.positionCallbacks[key] = { result in
        requestResult.finish(result)
      }
      manager.requestLocation()

      DispatchQueue.main.asyncAfter(deadline: .now() + timeoutSeconds + 0.25) {
        guard let callback = self.positionCallbacks.removeValue(forKey: key) else {
          return
        }
        self.positionManagers.removeValue(forKey: key)?.delegate = nil
        callback(self.jsonError("Location timed out. Check GPS and try again."))
      }
    }

    let waitResult = requestResult.semaphore.wait(timeout: .now() + timeoutSeconds + 2.0)
    if waitResult == .timedOut {
      DispatchQueue.main.sync {
        if let key = requestResult.getManagerID(),
           let callback = self.positionCallbacks.removeValue(forKey: key) {
          self.positionManagers.removeValue(forKey: key)?.delegate = nil
          callback(self.jsonError("Location timed out. Check GPS and try again."))
        }
        requestResult.finish(self.jsonError("Location timed out. Check GPS and try again."))
      }
    }
    return requestResult.getValue() ?? self.jsonError("The location request did not return a result.")
  }
  /**
   * Check permissions and return JSON string (called from ObjC/Rust)
   */
  @objc public func checkPermissionsJson() -> String {
    let status: String
    if !CLLocationManager.locationServicesEnabled() {
      status = "denied"
    } else {
      switch CLLocationManager.authorizationStatus() {
      case .notDetermined: status = "prompt"
      case .restricted, .denied: status = "denied"
      case .authorizedAlways, .authorizedWhenInUse: status = "granted"
      @unknown default: status = "prompt"
      }
    }
    let result: [String: String] = ["location": status, "coarseLocation": status]
    guard let data = try? JSONSerialization.data(withJSONObject: result),
          let json = String(data: data, encoding: .utf8) else {
      return "{\"location\":\"denied\",\"coarseLocation\":\"denied\"}"
    }
    return json
  }

  /**
   * Request permissions and return JSON string (called from ObjC/Rust)
   */
  @objc public func requestPermissionsJson(_ permissionsJson: String) -> String {
    guard CLLocationManager.locationServicesEnabled() else {
      return self.checkPermissionsJson()
    }
    if CLLocationManager.authorizationStatus() == .notDetermined {
      DispatchQueue.main.async {
        self.locationManagerOnMainThread().requestWhenInUseAuthorization()
      }
    }
    // The OS prompt is asynchronous. The app rechecks status on the next tap.
    return self.checkPermissionsJson()
  }

  //
  // CLLocationManagerDelegate methods
  //

  public func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    let key = ObjectIdentifier(manager)
    let callback = self.positionCallbacks.removeValue(forKey: key)
    self.positionManagers.removeValue(forKey: key)?.delegate = nil
    callback?(self.jsonError(error.localizedDescription))
  }

  public func locationManager(
    _ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]
  ) {
    let key = ObjectIdentifier(manager)
    let callback = self.positionCallbacks.removeValue(forKey: key)
    self.positionManagers.removeValue(forKey: key)?.delegate = nil
    guard let callback else { return }
    guard let location = locations.last else {
      callback(self.jsonError("The location service returned no coordinates."))
      return
    }
    callback(self.convertLocationToJson(location))
  }

  public func locationManager(
    _ manager: CLLocationManager, didChangeAuthorization status: CLAuthorizationStatus
  ) {
    guard status == .authorizedAlways || status == .authorizedWhenInUse else { return }
    // Retry only managers that were created for an individual pending request.
    for requestManager in self.positionManagers.values {
      requestManager.requestLocation()
    }
  }

  //
  // Internal/Helper methods
  //

  private func jsonError(_ message: String) -> String {
    let value: [String: String] = ["error": message]
    guard let data = try? JSONSerialization.data(withJSONObject: value),
          let json = String(data: data, encoding: .utf8) else {
      return "{\"error\":\"Location error\"}"
    }
    return json
  }

  private func convertLocationToJson(_ location: CLLocation) -> String {
    var ret: [String: Any] = [:]
    var coords: [String: Any] = [:]

    coords["latitude"] = location.coordinate.latitude
    coords["longitude"] = location.coordinate.longitude
    coords["accuracy"] = location.horizontalAccuracy
    coords["altitude"] = location.altitude
    coords["altitudeAccuracy"] = location.verticalAccuracy
    coords["speed"] = location.speed
    coords["heading"] = location.course
    ret["timestamp"] = Int((location.timestamp.timeIntervalSince1970 * 1000))
    ret["coords"] = coords

    if let jsonData = try? JSONSerialization.data(withJSONObject: ret),
       let jsonString = String(data: jsonData, encoding: .utf8) {
      return jsonString
    }

    return "{\"error\":\"Failed to serialize location\"}"
  }

}
