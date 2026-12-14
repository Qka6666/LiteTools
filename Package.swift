// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "LiteTools",
    platforms: [
        .macOS(.v14)
    ],
    products: [
        .executable(name: "LiteTools", targets: ["LiteTools"])
    ],
    targets: [
        .executableTarget(
            name: "LiteTools",
            path: "Sources/LiteTools",
            linkerSettings: [
                .linkedFramework("Carbon"),
                .linkedFramework("ServiceManagement")
            ]
        )
    ]
)
