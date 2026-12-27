# Sites per country (local verified run)

Run `18cae031-db1f-5f6d-9b7a-24fc217e4318`. Counts are computed **locally** from the verified processed artifacts; the remote isolated schema still holds boundaries only, so these are not remote counts yet.

- Geography: pinned Natural Earth 1:10m admin-0 boundaries.
- One row per country; a site matched to more than one country is counted once in each of those countries.
- `Source label` = country supplied by the source record. `Spatial match` = calculated point-in-polygon result. They are never merged or substituted for one another.

## Production stage (the 27,206 entities intended for publication)

Entities with at least one country attribution: 26757 of 27206. Country rows: 27140 across 123 countries (the row total is larger than the entity count because records whose source label conflicts with the spatial match appear under both countries and stay flagged for review).

| Country | Continent | Source label | Spatial match | Any attribution | Calculated only | Source only |
|---|---|---:|---:|---:|---:|---:|
| Palestine | Asia | 12 | 3245 | 3245 | 3233 | 0 |
| Turkey | Asia | 1195 | 2661 | 2746 | 1551 | 85 |
| United States of America | North America | 2703 | 2679 | 2703 | 0 | 24 |
| Greece | Europe | 1106 | 2305 | 2422 | 1316 | 117 |
| Israel | Asia | 34 | 2088 | 2090 | 2056 | 2 |
| Italy | Europe | 398 | 1691 | 1704 | 1306 | 13 |
| Cyprus | Asia | 1274 | 880 | 1315 | 41 | 435 |
| Spain | Europe | 312 | 989 | 990 | 678 | 1 |
| France | Europe | 227 | 974 | 979 | 752 | 5 |
| Tunisia | Africa | 42 | 932 | 936 | 894 | 4 |
| Austria | Europe | 30 | 896 | 896 | 866 | 0 |
| Algeria | Africa | 47 | 833 | 837 | 790 | 4 |
| Egypt | Africa | 72 | 570 | 573 | 501 | 3 |
| N. Cyprus | Asia | 13 | 376 | 384 | 371 | 8 |
| Syria | Asia | 38 | 353 | 355 | 317 | 2 |
| Iran | Asia | 32 | 319 | 319 | 287 | 0 |
| Iraq | Asia | 34 | 315 | 315 | 281 | 0 |
| Germany | Europe | 63 | 298 | 298 | 235 | 0 |
| Canada | North America | 265 | 198 | 265 | 0 | 67 |
| Romania | Europe | 128 | 255 | 257 | 129 | 2 |
| United Kingdom | Europe | 54 | 246 | 246 | 192 | 0 |
| Russia | Europe | 62 | 235 | 245 | 183 | 10 |
| India | Asia | 8 | 230 | 230 | 222 | 0 |
| Libya | Africa | 25 | 212 | 212 | 187 | 0 |
| Bulgaria | Europe | 65 | 163 | 171 | 106 | 8 |
| Portugal | Europe | 64 | 149 | 151 | 87 | 2 |
| Afghanistan | Asia | 10 | 147 | 147 | 137 | 0 |
| Jordan | Asia | 18 | 143 | 143 | 125 | 0 |
| Czechia | Europe | 48 | 115 | 115 | 67 | 0 |
| Ukraine | Europe | 22 | 102 | 103 | 81 | 1 |
| North Macedonia | Europe | 13 | 93 | 93 | 80 | 0 |
| Croatia | Europe | 30 | 87 | 92 | 62 | 5 |
| Georgia | Asia | 8 | 88 | 88 | 80 | 0 |
| Serbia | Europe | 14 | 85 | 85 | 71 | 0 |
| Uzbekistan | Asia | 8 | 67 | 67 | 59 | 0 |
| Albania | Europe | 25 | 66 | 66 | 41 | 0 |
| Hungary | Europe | 19 | 63 | 63 | 44 | 0 |
| Saudi Arabia | Asia | 2 | 63 | 63 | 61 | 0 |
| Sudan | Africa | 6 | 63 | 63 | 57 | 0 |
| Switzerland | Europe | 22 | 63 | 63 | 41 | 0 |
| Tajikistan | Asia | 3 | 60 | 60 | 57 | 0 |
| Belgium | Europe | 11 | 59 | 59 | 48 | 0 |
| Lebanon | Asia | 15 | 57 | 59 | 44 | 2 |
| Australia | Oceania | 58 | 58 | 58 | 0 | 0 |
| Turkmenistan | Asia | 7 | 53 | 53 | 46 | 0 |
| Morocco | Africa | 10 | 52 | 52 | 42 | 0 |
| Pakistan | Asia | 9 | 50 | 50 | 41 | 0 |
| Yemen | Asia | 6 | 50 | 50 | 44 | 0 |
| Armenia | Asia | 6 | 47 | 47 | 41 | 0 |
| Netherlands | Europe | 16 | 35 | 36 | 20 | 1 |
| Sweden | Europe | 25 | 33 | 34 | 9 | 1 |
| Slovakia | Europe | 10 | 32 | 32 | 22 | 0 |
| Cyprus U.N. Buffer Zone | Asia | 0 | 30 | 30 | 30 | 0 |
| Bosnia and Herz. | Europe | 3 | 29 | 29 | 26 | 0 |
| Sri Lanka | Asia | 2 | 27 | 27 | 25 | 0 |
| Poland | Europe | 3 | 26 | 26 | 23 | 0 |
| China | Asia | 16 | 21 | 21 | 5 | 0 |
| Azerbaijan | Asia | 4 | 18 | 18 | 14 | 0 |
| Montenegro | Europe | 3 | 16 | 16 | 13 | 0 |
| Japan | Asia | 15 | 15 | 15 | 0 | 0 |
| Belarus | Europe | 14 | 14 | 14 | 0 | 0 |
| Denmark | Europe | 0 | 14 | 14 | 14 | 0 |
| Kosovo | Europe | 0 | 13 | 13 | 13 | 0 |
| Luxembourg | Europe | 3 | 13 | 13 | 10 | 0 |
| Akrotiri | Asia | 1 | 11 | 11 | 10 | 0 |
| Slovenia | Europe | 2 | 11 | 11 | 9 | 0 |
| New Zealand | Oceania | 10 | 9 | 10 | 0 | 1 |
| Kazakhstan | Asia | 4 | 8 | 8 | 4 | 0 |
| Mexico | North America | 7 | 7 | 7 | 0 | 0 |
| Oman | Asia | 0 | 7 | 7 | 7 | 0 |
| Chile | South America | 6 | 6 | 6 | 0 | 0 |
| Dhekelia | Asia | 0 | 6 | 6 | 6 | 0 |
| Kuwait | Asia | 1 | 6 | 6 | 5 | 0 |
| United Arab Emirates | Asia | 2 | 6 | 6 | 4 | 0 |
| Brazil | South America | 5 | 4 | 5 | 0 | 1 |
| Bangladesh | Asia | 1 | 4 | 4 | 3 | 0 |
| Cambodia | Asia | 2 | 4 | 4 | 2 | 0 |
| Eritrea | Africa | 0 | 4 | 4 | 4 | 0 |
| Ethiopia | Africa | 1 | 4 | 4 | 3 | 0 |
| Greenland | North America | 4 | 3 | 4 | 0 | 1 |
| Malta | Europe | 1 | 4 | 4 | 3 | 0 |
| Myanmar | Asia | 4 | 4 | 4 | 0 | 0 |
| Djibouti | Africa | 1 | 3 | 3 | 2 | 0 |
| Guatemala | North America | 3 | 3 | 3 | 0 | 0 |
| Ireland | Europe | 1 | 3 | 3 | 2 | 0 |
| Liechtenstein | Europe | 0 | 3 | 3 | 3 | 0 |
| Namibia | Africa | 3 | 3 | 3 | 0 | 0 |
| Niger | Africa | 2 | 3 | 3 | 1 | 0 |
| Somalia | Africa | 2 | 3 | 3 | 1 | 0 |
| Vietnam | Asia | 3 | 3 | 3 | 0 | 0 |
| Argentina | South America | 2 | 2 | 2 | 0 | 0 |
| Bahrain | Asia | 0 | 2 | 2 | 2 | 0 |
| Indonesia | Asia | 2 | 2 | 2 | 0 | 0 |
| Kenya | Africa | 0 | 2 | 2 | 2 | 0 |
| Kyrgyzstan | Asia | 1 | 2 | 2 | 1 | 0 |
| Monaco | Europe | 1 | 2 | 2 | 1 | 0 |
| Mongolia | Asia | 1 | 2 | 2 | 1 | 0 |
| Peru | South America | 2 | 2 | 2 | 0 | 0 |
| Somaliland | Africa | 1 | 1 | 2 | 1 | 1 |
| Tanzania | Africa | 1 | 2 | 2 | 1 | 0 |
| Zimbabwe | Africa | 1 | 2 | 2 | 1 | 0 |
| Angola | Africa | 1 | 1 | 1 | 0 | 0 |
| Belize | North America | 1 | 1 | 1 | 0 | 0 |
| Bolivia | South America | 1 | 1 | 1 | 0 | 0 |
| Br. Indian Ocean Ter. | Seven seas (open ocean) | 1 | 0 | 1 | 0 | 1 |
| Gabon | Africa | 1 | 1 | 1 | 0 | 0 |
| Guernsey | Europe | 0 | 1 | 1 | 1 | 0 |
| Guinea-Bissau | Africa | 1 | 1 | 1 | 0 | 0 |
| Latvia | Europe | 1 | 1 | 1 | 0 | 0 |
| Lithuania | Europe | 1 | 0 | 1 | 0 | 1 |
| Malaysia | Asia | 1 | 0 | 1 | 0 | 1 |
| Mauritania | Africa | 1 | 1 | 1 | 0 | 0 |
| Montserrat | North America | 1 | 1 | 1 | 0 | 0 |
| Nepal | Asia | 1 | 1 | 1 | 0 | 0 |
| Nigeria | Africa | 1 | 1 | 1 | 0 | 0 |
| Norway | Europe | 1 | 1 | 1 | 0 | 0 |
| Qatar | Asia | 1 | 1 | 1 | 0 | 0 |
| South Africa | Africa | 1 | 1 | 1 | 0 | 0 |
| Thailand | Asia | 1 | 1 | 1 | 0 | 0 |
| U.S. Minor Outlying Is. | North America | 1 | 0 | 1 | 0 | 1 |
| Vatican | Europe | 0 | 1 | 1 | 1 | 0 |
| Venezuela | South America | 1 | 1 | 1 | 0 | 0 |
| W. Sahara | Africa | 1 | 1 | 1 | 0 | 0 |

### Production gaps

- Sites with no source label and no spatial match: 449
- Sites with no source label and an ambiguous multi-country match: 0
- Sites where a source label and the spatial match disagree: 383
- Sites with multiple boundary matches: 0

## Staging stage (29,840 entities, includes blocked and no-geometry rows)

| Country | Continent | Source label | Spatial match | Any attribution |
|---|---|---:|---:|---:|
| Palestine | Asia | 12 | 3245 | 3245 |
| Turkey | Asia | 1195 | 2687 | 2772 |
| United States of America | North America | 2703 | 2679 | 2703 |
| Greece | Europe | 1106 | 2317 | 2434 |
| Israel | Asia | 34 | 2088 | 2090 |
| Italy | Europe | 398 | 1710 | 1723 |
| Cyprus | Asia | 1274 | 880 | 1315 |
| Spain | Europe | 312 | 993 | 994 |
| France | Europe | 227 | 977 | 982 |
| Tunisia | Africa | 42 | 932 | 936 |
| Austria | Europe | 30 | 896 | 896 |
| Algeria | Africa | 47 | 834 | 838 |
| Egypt | Africa | 72 | 572 | 575 |
| N. Cyprus | Asia | 13 | 376 | 384 |
| Syria | Asia | 38 | 355 | 357 |
| Iran | Asia | 32 | 323 | 323 |
| Iraq | Asia | 34 | 320 | 320 |
| Germany | Europe | 63 | 299 | 299 |
| Canada | North America | 265 | 198 | 265 |
| Romania | Europe | 128 | 255 | 257 |
| Russia | Europe | 62 | 236 | 246 |
| United Kingdom | Europe | 54 | 246 | 246 |
| India | Asia | 8 | 230 | 230 |
| Libya | Africa | 25 | 212 | 212 |
| Bulgaria | Europe | 65 | 163 | 171 |
| Portugal | Europe | 64 | 150 | 152 |
| Afghanistan | Asia | 10 | 151 | 151 |
| Jordan | Asia | 18 | 143 | 143 |
| Czechia | Europe | 48 | 115 | 115 |
| Ukraine | Europe | 22 | 102 | 103 |
| North Macedonia | Europe | 13 | 93 | 93 |
| Croatia | Europe | 30 | 87 | 92 |
| Georgia | Asia | 8 | 88 | 88 |
| Serbia | Europe | 14 | 85 | 85 |
| Uzbekistan | Asia | 8 | 68 | 68 |
| Albania | Europe | 25 | 66 | 66 |
| Sudan | Africa | 6 | 64 | 64 |
| Hungary | Europe | 19 | 63 | 63 |
| Saudi Arabia | Asia | 2 | 63 | 63 |
| Switzerland | Europe | 22 | 63 | 63 |
| Tajikistan | Asia | 3 | 61 | 61 |
| Belgium | Europe | 11 | 59 | 59 |
| Lebanon | Asia | 15 | 57 | 59 |
| Australia | Oceania | 58 | 58 | 58 |
| Pakistan | Asia | 9 | 54 | 54 |
| Turkmenistan | Asia | 7 | 54 | 54 |
| Morocco | Africa | 10 | 52 | 52 |
| Yemen | Asia | 6 | 50 | 50 |
| Armenia | Asia | 6 | 47 | 47 |
| Netherlands | Europe | 16 | 35 | 36 |
| Sweden | Europe | 25 | 33 | 34 |
| Slovakia | Europe | 10 | 32 | 32 |
| Cyprus U.N. Buffer Zone | Asia | 0 | 30 | 30 |
| Bosnia and Herz. | Europe | 3 | 29 | 29 |
| Poland | Europe | 3 | 27 | 27 |
| Sri Lanka | Asia | 2 | 27 | 27 |
| China | Asia | 16 | 21 | 21 |
| Azerbaijan | Asia | 4 | 19 | 19 |
| Montenegro | Europe | 3 | 16 | 16 |
| Japan | Asia | 15 | 15 | 15 |
| Belarus | Europe | 14 | 14 | 14 |
| Denmark | Europe | 0 | 14 | 14 |
| Kosovo | Europe | 0 | 13 | 13 |
| Luxembourg | Europe | 3 | 13 | 13 |
| Akrotiri | Asia | 1 | 11 | 11 |
| Slovenia | Europe | 2 | 11 | 11 |
| New Zealand | Oceania | 10 | 9 | 10 |
| Kazakhstan | Asia | 4 | 8 | 8 |
| Mexico | North America | 7 | 7 | 7 |
| Oman | Asia | 0 | 7 | 7 |
| Chile | South America | 6 | 6 | 6 |
| Dhekelia | Asia | 0 | 6 | 6 |
| Kuwait | Asia | 1 | 6 | 6 |
| United Arab Emirates | Asia | 2 | 6 | 6 |
| Brazil | South America | 5 | 4 | 5 |
| Bangladesh | Asia | 1 | 4 | 4 |
| Cambodia | Asia | 2 | 4 | 4 |
| Eritrea | Africa | 0 | 4 | 4 |
| Ethiopia | Africa | 1 | 4 | 4 |
| Greenland | North America | 4 | 3 | 4 |
| Malta | Europe | 1 | 4 | 4 |
| Myanmar | Asia | 4 | 4 | 4 |
| Djibouti | Africa | 1 | 3 | 3 |
| Guatemala | North America | 3 | 3 | 3 |
| Ireland | Europe | 1 | 3 | 3 |
| Liechtenstein | Europe | 0 | 3 | 3 |
| Namibia | Africa | 3 | 3 | 3 |
| Niger | Africa | 2 | 3 | 3 |
| Somalia | Africa | 2 | 3 | 3 |
| Vietnam | Asia | 3 | 3 | 3 |
| Argentina | South America | 2 | 2 | 2 |
| Bahrain | Asia | 0 | 2 | 2 |
| Indonesia | Asia | 2 | 2 | 2 |
| Kenya | Africa | 0 | 2 | 2 |
| Kyrgyzstan | Asia | 1 | 2 | 2 |
| Monaco | Europe | 1 | 2 | 2 |
| Mongolia | Asia | 1 | 2 | 2 |
| Peru | South America | 2 | 2 | 2 |
| Somaliland | Africa | 1 | 1 | 2 |
| Tanzania | Africa | 1 | 2 | 2 |
| Zimbabwe | Africa | 1 | 2 | 2 |
| Angola | Africa | 1 | 1 | 1 |
| Belize | North America | 1 | 1 | 1 |
| Bolivia | South America | 1 | 1 | 1 |
| Br. Indian Ocean Ter. | Seven seas (open ocean) | 1 | 0 | 1 |
| Gabon | Africa | 1 | 1 | 1 |
| Guernsey | Europe | 0 | 1 | 1 |
| Guinea-Bissau | Africa | 1 | 1 | 1 |
| Latvia | Europe | 1 | 1 | 1 |
| Lithuania | Europe | 1 | 0 | 1 |
| Malaysia | Asia | 1 | 0 | 1 |
| Mauritania | Africa | 1 | 1 | 1 |
| Montserrat | North America | 1 | 1 | 1 |
| Nepal | Asia | 1 | 1 | 1 |
| Nigeria | Africa | 1 | 1 | 1 |
| Norway | Europe | 1 | 1 | 1 |
| Qatar | Asia | 1 | 1 | 1 |
| South Africa | Africa | 1 | 1 | 1 |
| Thailand | Asia | 1 | 1 | 1 |
| U.S. Minor Outlying Is. | North America | 1 | 0 | 1 |
| Vatican | Europe | 0 | 1 | 1 |
| Venezuela | South America | 1 | 1 | 1 |
| W. Sahara | Africa | 1 | 1 | 1 |

### Staging gaps

- No geometry, therefore unattributable: 2532
- No source label and no spatial match: 456
- No source label and an ambiguous multi-country match: 0
- Source label versus spatial mismatch: 383

## Caveats

- These are settlement/entity counts, not a claim that every entity is a distinct archaeological site: duplicate review is still pending (2,471 review-only candidate pairs, zero automatic merges).
- Country borders are modern reference geography, not historical polities. The Natural Earth layer splits the southern Levant between Israel and Palestine (West Bank/Gaza) and Cyprus between Cyprus and N. Cyprus; those splits follow the boundary layer and stay reviewable, they carry no political claim.
- Source labels and spatial matches are stored side by side. Where they disagree (383 production entities) both countries are reported and the row stays flagged for review instead of one value overwriting the other.
- Points that fall outside every polygon usually reflect coastal/island geometry simplification in the boundary layer; they stay unresolved rather than being snapped to the nearest country.

Machine-readable form: `reports/country_site_counts.json`.
