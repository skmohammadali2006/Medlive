// swift-tools-version:5.9
// Copyright 2019-2023 The Dioxus Project Authors
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

import PackageDescription

let package = Package(
    name: "MedliveLocationPlugin",
    platforms: [.iOS(.v16)],
    products: [
        .library(name: "MedliveLocationPlugin", type: .static, targets: ["MedliveLocationPlugin"])
    ],
    dependencies: [],
    targets: [
        .target(
            name: "MedliveLocationPlugin",
            path: "Sources",
            linkerSettings: [
                .linkedFramework("CoreLocation"),
                .linkedFramework("Foundation")
            ]
        )
    ]
)
