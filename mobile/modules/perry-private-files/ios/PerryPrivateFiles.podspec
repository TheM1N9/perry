Pod::Spec.new do |s|
  s.name           = 'PerryPrivateFiles'
  s.version        = '1.0.0'
  s.summary        = "Files of Perry's phone app that can't be read while the phone is locked."
  s.author         = 'Perry'
  s.license        = 'MIT'
  s.homepage       = 'https://github.com/TheM1N9/perry'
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
