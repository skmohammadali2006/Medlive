// Copyright 2019-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

import CoreLocation
import Foundation
import Security
import Dispatch

/**
 * Simplified GeolocationPlugin for Dioxus that works without Tauri dependencies.
 * This can be shared with Tauri plugins with minimal changes.
 */
@objc(GeolocationPlugin)
public class GeolocationPlugin: NSObject, CLLocationManagerDelegate {
  // CLLocationManager must be created and used on the main thread. The Rust
  // bridge waits on a worker thread, while this object receives native callbacks
  // on the main queue.
  private var locationManager: CLLocationManager?
  private var positionCallbacks: [String: (String) -> Void] = [:]

  override init() {
    super.init()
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

    let callbackId = UUID().uuidString
    let semaphore = DispatchSemaphore(value: 0)
    var responseJson: String?

    DispatchQueue.main.async {
      guard CLLocationManager.locationServicesEnabled() else {
        responseJson = self.jsonError("Location services are disabled.")
        semaphore.signal()
        return
      }

      let manager = self.locationManagerOnMainThread()
      let authorization = CLLocationManager.authorizationStatus()
      guard authorization == .authorizedAlways || authorization == .authorizedWhenInUse else {
        responseJson = self.jsonError("Location permission is not granted. Allow location access in Settings and try again.")
        semaphore.signal()
        return
      }

      if let lastLocation = manager.location {
        let ageMs = Date().timeIntervalSince(lastLocation.timestamp) * 1000
        if maximumAgeMs > 0 && ageMs <= maximumAgeMs {
          responseJson = self.convertLocationToJson(lastLocation)
          semaphore.signal()
          return
        }
      }

      self.positionCallbacks[callbackId] = { result in
        responseJson = result
        semaphore.signal()
      }

      manager.desiredAccuracy = enableHighAccuracy ? kCLLocationAccuracyBest : kCLLocationAccuracyKilometer
      manager.requestLocation()

      DispatchQueue.main.asyncAfter(deadline: .now() + timeoutSeconds + 0.25) {
        if let callback = self.positionCallbacks.removeValue(forKey: callbackId) {
          callback(self.jsonError("Location timed out. Check GPS and try again."))
        }
      }
    }

    let waitResult = semaphore.wait(timeout: .now() + timeoutSeconds + 2.0)
    if waitResult == .timedOut {
      DispatchQueue.main.sync {
        if let callback = self.positionCallbacks.removeValue(forKey: callbackId) {
          callback(self.jsonError("Location timed out. Check GPS and try again."))
        }
      }
    }
    return responseJson ?? self.jsonError("The location request did not return a result.")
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
    let errorMessage = error.localizedDescription

    // Notify all position callbacks with valid JSON, even when the
    // native error message contains quotes or other escaped characters.
    for (_, callback) in self.positionCallbacks {
      callback(self.jsonError(errorMessage))
    }
    self.positionCallbacks.removeAll()

  }

  public func locationManager(
    _ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]
  ) {
    guard let location = locations.last else {
      return
    }

    let resultJson = self.convertLocationToJson(location)

    // Notify all position callbacks
    for (_, callback) in self.positionCallbacks {
      callback(resultJson)
    }
    self.positionCallbacks.removeAll()

  }

  public func locationManager(
    _ manager: CLLocationManager, didChangeAuthorization status: CLAuthorizationStatus
  ) {
    if !self.positionCallbacks.isEmpty,
       status == .authorizedAlways || status == .authorizedWhenInUse {
      self.locationManagerOnMainThread().requestLocation()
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
