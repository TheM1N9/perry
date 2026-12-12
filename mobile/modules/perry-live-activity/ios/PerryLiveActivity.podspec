Pod::Spec.new do |s|
  s.name           = 'PerryLiveActivity'
  s.version        = '1.0.0'
  s.summary        = "Shows the phone's meeting recording and a running chat reply on the lock screen and in the Dynamic Island."
  s.author         = 'Perry'
  s.license        = 'MIT'
  s.homepage       = 'https://github.com/TheM1N9/perry'
  # LiveActivityIntent (Pause and Stop on the activity) is iOS 17's.
  s.platforms      = { :ios => '17.5' }
  s.source         = { :path => '.' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'ActivityKit', 'AppIntents'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '*.swift'
end
