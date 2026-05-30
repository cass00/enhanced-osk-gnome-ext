#!/bin/sh

# Run this script to package all necessary extension files into a .zip

root_dir=$PWD
zip_filename="enhancedosk@cass00.github.io.shell-extension.zip"

# Remove existing .zip
rm -f "$zip_filename"

# Compile gschemas.compiled
cd src/schemas || exit
glib-compile-schemas .

cd "$root_dir" || exit

# Create expected .zip folders structure
mkdir dist
cp LICENSE README.md src/*.js src/metadata.json dist/
mkdir dist/schemas
cp src/schemas/gschemas.compiled src/schemas/org.gnome.shell.extensions.enhancedosk.gschema.xml dist/schemas/

# Add necessary extension files to archive
cd dist/ || exit
zip -r "../$zip_filename" ./*
cd "$root_dir" || exit

# Cleanup
rm -r dist src/schemas/*.compiled
