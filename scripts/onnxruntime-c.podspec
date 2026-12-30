# GitHub IPA builds only. The upstream pod's download host has a broken TLS
# certificate (microsoft/onnxruntime#34408). Use Microsoft's iOS NuGet build
# of the same version, not an unverified download of the CocoaPods archive.
Pod::Spec.new do |s|
  s.name = 'onnxruntime-c'
  s.version = '1.30.0'
  s.summary = 'ONNX Runtime C/C++ library for iOS'
  s.homepage = 'https://github.com/microsoft/onnxruntime'
  s.author = 'Microsoft'
  s.license = { :type => 'MIT', :file => 'LICENSE' }
  s.platform = :ios, '15.1'
  s.source = {
    :http => "https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/#{s.version}/microsoft.ml.onnxruntime.#{s.version}.nupkg",
    :type => 'zip',
    :sha256 => '30df119bd9164eaa187666d93147448fdd4a9a1a3caf83f1505daf7af2d1c5d2'
  }
  s.prepare_command = <<~SH
    set -eu
    unzip -q runtimes/ios/native/onnxruntime.xcframework.zip
    cp -R onnxruntime.xcframework/ios-arm64/onnxruntime.framework/Headers Headers
    test -s Headers/onnxruntime_cxx_api.h
  SH
  s.static_framework = true
  s.vendored_frameworks = 'onnxruntime.xcframework'
  s.source_files = 'Headers/*.h'
  s.preserve_paths = 'LICENSE', 'ThirdPartyNotices.txt'
  s.libraries = 'c++'
  s.weak_frameworks = 'CoreML'
  s.frameworks = 'CoreFoundation', 'Foundation', 'Network', 'Security', 'SystemConfiguration', 'UIKit'
  s.pod_target_xcconfig = { 'OTHER_CPLUSPLUSFLAGS' => '-fvisibility=hidden -fvisibility-inlines-hidden' }
end
