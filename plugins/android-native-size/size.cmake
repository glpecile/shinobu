if(CMAKE_BUILD_TYPE STREQUAL "Debug")
  return()
endif()

add_compile_options(-flto=thin $<$<COMPILE_LANGUAGE:CXX>:-fvisibility-inlines-hidden>)
add_link_options(
  -flto=thin
  -Wl,--icf=safe
  -Wl,--pack-dyn-relocs=android
  -Wl,--version-script=${CMAKE_CURRENT_LIST_DIR}/local-std.map
)
