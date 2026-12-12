Pod::Spec.new do |s|
  s.name           = 'PerryShare'
  s.version        = '1.0.0'
  s.summary        = "Where the share sheet's queue is, and when something was added to it."
  s.author         = 'Perry'
  s.license        = 'MIT'
  s.homepage       = 'https://github.com/TheM1N9/perry'
  s.platforms      = { :ios => '17.5' }
  s.source         = { :path => '.' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '*.swift'
end
