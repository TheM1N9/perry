import ExpoModulesCore
import Foundation

/// iOS keeps an app's files readable once the phone has been unlocked after a restart. expo-file-system can't ask for more.
public final class PerryPrivateFilesModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PerryPrivateFiles")

    /// This file can be read and written only while the phone is unlocked. Throws when that can't be had.
    Function("protect") { (file: URL) in
      try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: file.path)
    }
  }
}
