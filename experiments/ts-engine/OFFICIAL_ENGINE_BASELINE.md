# Linha de base do motor oficial (C#) nesta máquina

Registrado em 2026-12-06. Corrige a suposição herdada das PRs #52/#53/#57 de que o
SDK .NET não existia no ambiente: ele existe aqui.

## Ambiente

- `dotnet --version` → **10.0.402** (`C:\Program Files\dotnet\dotnet.exe`).
- Clone raso da main em `%TEMP%\indexcities-push`.

## Build do headless oficial

```
dotnet build src/IndexCities.Headless -c Release
```

Compila `IndexCities.Simulation` e `IndexCities.Headless` (net8.0) em ~6 s, zero
erros. Ou seja: o núcleo oficial é executável localmente, sem Godot.

## Primeira medição (censo)

```
dotnet run -c Release --no-build -- census cycle --days=7 --seed=42
```

- Fixture `cycle` (obras reais): 47–48 Sims, 42 veículos.
- ~24 s por dia simulado (`perDay=23,95s`, `eff=3607x`), `hours80y=194`,
  working set 63 MB, save de 1,3 MB (`sha256=3D660ECDDB737F28`), `INVARIANTS OK`.
- Censo: 92,6% dos SIMs parados (casa/trabalho/loja), 1,1% andando, 6,3% em
  veículo; 12,2% dos veículos em viagem; retenções "Fila na faixa" 65,7%,
  "Aguardando espaço para acessar a faixa" 20,1%, "Fila para acesso de carga" 13,9%.

## Contraste com o experimento TypeScript

- TS: ~6–20 ms por dia com 10 mil Sims (≈ 0,6–2 µs por Sim-dia).
- C# oficial: ~24 s por dia com 48 Sims (≈ 0,5 s por Sim-dia).
- Diferença de ~5 ordens de grandeza por Sim-dia, coerente com o nível de
  detalhe físico do oficial (veículos, filas, travessias, obras).
- O censo do TS (`node src/run.ts census --pop 10000 --years 1 --seed 42`)
  expõe as mesmas categorias (casa/trabalho/andando/veículo, refeições,
  salários, saúde, satisfação) para comparação lado a lado.

## O que isso significa para o oráculo de equivalência

O motor oficial expõe estado observável: população, vivos, empregados, veículos,
viagens, razão contábil, histórico, refeições, salários, saúde, satisfação, além de
save/load com SHA-256. Como os dois motores têm modelos diferentes, a comparação
honesta é **comportamental** (invariantes, respostas causais aos mesmos estímulos,
distribuição de estados), não bit a bit. O próximo passo é definir cenários
comparáveis e um protocolo de diferenças aceitáveis.
