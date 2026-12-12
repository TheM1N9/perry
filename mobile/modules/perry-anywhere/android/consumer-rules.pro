# iroh's Kotlin bindings reach its native library through JNA, which finds its Structure and Callback classes by reflection:
# R8 must keep them, and JNA's desktop-only window code names java.awt, which Android doesn't have.
-dontwarn java.awt.**
-keep class com.sun.jna.** { *; }
-keepclassmembers class * extends com.sun.jna.** { public *; }
-keep class computer.iroh.** { *; }
-keep class uniffi.** { *; }
