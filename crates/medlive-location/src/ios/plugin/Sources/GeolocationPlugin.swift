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
  private let locationManager = CLLocationManager()
  private var positionCallbacks: [String: (String) -> Void] = [:]

  override init() {
    super.init()
    locationManager.delegate = self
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

  @objc public func saveStoredSessionJson(_ sessionJson: String) -> Bool {
    guard !sessionJson.isEmpty, sessionJson.utf8.count <= 65536 else { return false }
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "com.medlive.auth.session.v1",
      kSecAttrAccount as String: "session"
    ]
    SecItemDelete(query as CFDictionary)
    var attributes = query
    attributes[kSecValueData as String] = Data(sessionJson.utf8)
    attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    return SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess
  }

  @objc public func clearStoredSession() -> Bool {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "com.medlive.auth.session.v1",
      kSecAttrAccount as String: "session"
    ]
    let status = SecItemDelete(query as CFDictionary)
    return status == errSecSuccess || status == errSecItemNotFound
  }

  /**
   * Get current position as JSON string (called from ObjC/Rust)
   */
  @objc public func getCurrentPositionJson(_ optionsJson: String) -> String {
    // Parse options from JSON
    guard let optionsData = optionsJson.data(using: .utf8),
          let optionsDict = try? JSONSerialization.jsonObject(with: optionsData) as? [String: Any] else {
      return self.jsonError("Invalid options JSON")
    }

    let enableHighAccuracy = optionsDict["enableHighAccuracy"] as? Bool ?? false
    let timeoutMs = optionsDict["timeout"] as? Double ?? 10000
    let maximumAgeMs = optionsDict["maximumAge"] as? Double ?? 0

    // If we have a recent cached location, return it immediately
    if let lastLocation = self.locationManager.location {
      let ageMs = Date().timeIntervalSince(lastLocation.timestamp) * 1000
      if maximumAgeMs > 0 && ageMs <= maximumAgeMs {
        return self.convertLocationToJson(lastLocation)
      }
    }

    let callbackId = UUID().uuidString
    let semaphore = DispatchSemaphore(value: 0)
    var responseJson: String?

    self.positionCallbacks[callbackId] = { result in
      responseJson = result
      semaphore.signal()
    }

    if enableHighAccuracy {
      self.locationManager.desiredAccuracy = kCLLocationAccuracyBest
    } else {
      self.locationManager.desiredAccuracy = kCLLocationAccuracyKilometer
    }

    if CLLocationManager.authorizationStatus() == .notDetermined {
      self.locationManager.requestWhenInUseAuthorization()
    } else {
      self.locationManager.requestLocation()
    }

    let timeoutSeconds = max(timeoutMs / 1000.0, 0.1)
    let deadline = Date().addingTimeInterval(timeoutSeconds)
    while responseJson == nil && Date() < deadline {
      let _ = RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.05))
      if semaphore.wait(timeout: .now()) == .success {
        break
      }
    }

    if let json = responseJson {
      return json
    } else {
      // Timed out waiting for location
      self.positionCallbacks.removeValue(forKey: callbackId)
      let error = ["error": "Timeout waiting for location"]
      return (try? JSONSerialization.data(withJSONObject: error)).flatMap {
        String(data: $0, encoding: .utf8)
      } ?? "{\"error\":\"Timeout waiting for location\"}"
    }
  }

  /**
   * Check permissions and return JSON string (called from ObjC/Rust)
   */
  @objc public func checkPermissionsJson() -> String {
    var status: String = ""

    if CLLocationManager.locationServicesEnabled() {
      switch CLLocationManager.authorizationStatus() {
      case .notDetermined:
        status = "prompt"
      case .restricted, .denied:
        status = "denied"
      case .authorizedAlways, .authorizedWhenInUse:
        status = "granted"
      @unknown default:
        status = "prompt"
      }
    } else {
      return self.jsonError("Location services are not enabled")
    }

    let result: [String: String] = ["location": status, "coarseLocation": status]

    if let jsonData = try? JSONSerialization.data(withJSONObject: result),
       let jsonString = String(data: jsonData, encoding: .utf8) {
      return jsonString
    }

    return ""
  }

  /**
   * Request permissions and return JSON string (called from ObjC/Rust)
   */
  @objc public func requestPermissionsJson(_ permissionsJson: String) -> String {
    if CLLocationManager.locationServicesEnabled() {
      if CLLocationManager.authorizationStatus() == .notDetermined {
        DispatchQueue.main.async {
          self.locationManager.requestWhenInUseAuthorization()
        }
        // Return current status - actual result comes via delegate
        return self.checkPermissionsJson()
      } else {
        return self.checkPermissionsJson()
      }
    } else {
      return self.jsonError("Location services are not enabled")
    }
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
    if !self.positionCallbacks.isEmpty {
      self.locationManager.requestLocation()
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
