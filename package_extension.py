"""Build a local VSIX from an explicit runtime allowlist without npm tooling."""

import json
from pathlib import Path
import xml.etree.ElementTree as ET
import zipfile

HERE = Path(__file__).resolve().parent
FILES = [
    "package.json", "extension.js", "experiment-core.js", "query-runtime.js",
    "query-agent.js", "query_worker.py", "ontology-index.js", "judge.js", "results-store.js", "answer-key.json",
    "requirements-ui.txt", "README.md",
    "ui/index.html", "ui/style.css", "ui/app.js", "ui/stage.js", "ui/flow.js", "ui/rbi-logo.png", "ui/experiment.json",
    "data/dim_country.csv", "data/dim_product.csv", "data/dim_fx_rate.csv",
    "data/fact_lending_monthly.csv", "ontology.md", "ontology.ttl",
]


def build() -> Path:
    metadata = json.loads((HERE / "package.json").read_text(encoding="utf-8"))
    namespace = "http://schemas.microsoft.com/developer/vsx-schema/2011"
    ET.register_namespace("", namespace)
    def tag(name: str) -> str:
        return f"{{{namespace}}}{name}"
    manifest = ET.Element(tag("PackageManifest"), {"Version": "2.0.0"})
    information = ET.SubElement(manifest, tag("Metadata"))
    ET.SubElement(information, tag("Identity"), {
        "Id": metadata["name"], "Version": metadata["version"],
        "Publisher": metadata["publisher"], "Language": "en-US",
    })
    ET.SubElement(information, tag("DisplayName")).text = metadata["displayName"]
    ET.SubElement(information, tag("Description")).text = metadata["description"]
    ET.SubElement(information, tag("Categories")).text = "Other"
    properties = ET.SubElement(information, tag("Properties"))
    ET.SubElement(properties, tag("Property"), {
        "Id": "Microsoft.VisualStudio.Code.Engine", "Value": metadata["engines"]["vscode"],
    })
    ET.SubElement(properties, tag("Property"), {
        "Id": "Microsoft.VisualStudio.Code.ExecutesCode", "Value": "true",
    })
    installation = ET.SubElement(manifest, tag("Installation"))
    ET.SubElement(installation, tag("InstallationTarget"), {"Id": "Microsoft.VisualStudio.Code"})
    ET.SubElement(manifest, tag("Dependencies"))
    assets = ET.SubElement(manifest, tag("Assets"))
    ET.SubElement(assets, tag("Asset"), {
        "Type": "Microsoft.VisualStudio.Code.Manifest",
        "Path": "extension/package.json", "Addressable": "true",
    })
    types = ET.Element("Types", xmlns="http://schemas.openxmlformats.org/package/2006/content-types")
    for extension, content_type in {
        "json": "application/json", "js": "application/javascript", "html": "text/html",
        "css": "text/css", "csv": "text/csv", "md": "text/markdown",
        "ttl": "text/turtle", "py": "text/plain", "txt": "text/plain",
        "png": "image/png", "vsixmanifest": "text/xml",
    }.items():
        ET.SubElement(types, "Default", Extension=extension, ContentType=content_type)
    destination = HERE / f"{metadata['name']}-{metadata['version']}.vsix"
    with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED) as package:
        package.writestr("[Content_Types].xml", ET.tostring(types, encoding="utf-8", xml_declaration=True))
        package.writestr("extension.vsixmanifest", ET.tostring(manifest, encoding="utf-8", xml_declaration=True))
        for relative in FILES:
            package.write(HERE.joinpath(*relative.split("/")), f"extension/{relative}")
    with zipfile.ZipFile(destination) as package:
        if package.testzip() is not None:
            raise ValueError("VSIX integrity check failed")
        ET.fromstring(package.read("extension.vsixmanifest"))
        if len(package.namelist()) != len(FILES) + 2:
            raise ValueError("Unexpected VSIX contents")
    return destination


if __name__ == "__main__":
    print(f"Built {build()}")
