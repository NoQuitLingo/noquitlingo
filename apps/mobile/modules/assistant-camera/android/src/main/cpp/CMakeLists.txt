cmake_minimum_required(VERSION 3.22.1)
project(assistant_camera C)

if(ANDROID_ABI STREQUAL "arm64-v8a")
  add_library(assistant_camera SHARED portrait.c)
  target_compile_options(assistant_camera PRIVATE -O3)
endif()
