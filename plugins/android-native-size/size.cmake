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

if(DEFINED ENV{THINLTO_CACHE_DIR})
  add_link_options(
    -Wl,--thinlto-cache-dir=$ENV{THINLTO_CACHE_DIR}
    -Wl,--thinlto-cache-policy=prune_after=0s:cache_size_bytes=1g
  )
endif()
