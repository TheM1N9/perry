Pod::Spec.new do |s|
  s.name           = 'PerryAnywhere'
  s.version        = '1.0.0'
  s.summary        = 'Reaches the paired Perry from any network, over iroh.'
  s.author         = 'Perry'
  s.license        = 'MIT'
  s.homepage       = 'https://github.com/TheM1N9/perry'
  # iroh's own floor, and so the app's (app.json).
  s.platforms      = { :ios => '17.5' }
  s.source         = { :path => '.' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'
  # iroh left CocoaPods at 0.20. The version is the computer's too (package.json): its public relays serve the newest.
  spm_dependency(s, url: 'https://github.com/n0-computer/iroh-ffi', requirement: { kind: 'exactVersion', version: '1.2.0' }, products: ['IrohLib'])
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '*.swift'
end
