# From T3 Code's apps/mobile/modules/t3-native-controls/ios/T3NativeControls.podspec, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
# Perry's edits: Perry's summary, iOS 15.1 as its own floor (the app's is in app.json), and no icon bundle (Perry's tabs are SF Symbols).
Pod::Spec.new do |s|
  s.name           = 'T3NativeControls'
  s.version        = '1.0.0'
  s.summary        = "UIKit controls ported from T3 Code for Perry's phone app."
  s.description    = 'UIKit-backed controls that match native iOS navigation chrome.'
  s.author         = 'T3 Tools'
  s.license        = 'MIT'
  s.homepage       = 'https://github.com/pingdotgg/t3code'
  s.platforms      = {
    :ios => '15.1',
  }
  s.source         = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }
  s.source_files = '**/*.{h,m,mm,swift,hpp,cpp}'
end
