# Continuidade do experimento TypeScript

Registro compacto para retomada sem depender de conversas anteriores.
Atualizado a cada ciclo validado.

## Último estado validado

- Branch: `experiment/ts-simulation-engine` (`experiments/ts-engine`).
- Último commit validado: `34c301d` (tributação imobiliária).
- Testes: 30/30 (`node --test "test/*.test.ts"`).
- Benchmarks de 80 anos, 3 sementes, mesmo commit: pior caso 535 s,
  mínimo diário de população 10.098, final entre 14,9 mil e 15,8 mil.
  Tabela completa em `REPORT.md`.

## Evidências reproduzíveis

```bash
node --test "test/*.test.ts"                                  # 30 testes
node src/run.ts run --pop 10000 --years 80 --seed 7           # benchmark
node src/run.ts story --pop 2000 --years 5 --seed 7           # biografia real
```

Arquivos de resultado citados no relatório ficam em `tmp/` (não versionado):
`tests_*.txt`, `res_s*.txt`, `tax_s*.txt`.

## Hipóteses descartadas (e por quê)

- **Migração reagindo ao número bruto de vagas abertas**: causou imigração
  exponencial (18 mil habitantes no ano 18). Mantido o proxy conservador.
- **Construção dimensionada apenas por leitos totais**: não muda nada, porque
  o problema é a distribuição (famílias grandes em unidades pequenas), não o
  total de leitos.
- **Superlotação livre sem suavizar a penalidade de fertilidade**: permitir
  superlotar reduziu despejos, mas a penalidade 0,5 derrubou a população para
  7,6 mil em 80 anos. Suavizada para 0,8 e fertilidade calibrada em 1,55.
- **Escalar a receita das empresas pelo fator de serviço**: é inócuo, pois a
  receita total é a demanda e só a distribuição entre empresas muda. O déficit
  agora atua na produção real.
- **Despejo mensal com dívida perpétua**: ciclo infinito (957 mil despejos em
  20 anos). Corrigido com liquidação e perda absorvida pelo credor, guarda de
  menores e reserva do aluguel na compra de comida.

## Principal bloqueio

Lacuna de fidelidade: o motor é um núcleo headless com sistemas reais
(dinheiro conservado, eventos por Sim, posições, lojas, infraestrutura), mas
ainda NÃO implementa a camada física do IndexCities descrita na SPEC:
veículos como entidades (combustível, estacionamento, quebras), travessias de
pedestres, materiais de construção e a integração Godot. As comparações de
escala provam o núcleo, não o jogo completo.

## Próxima ação técnica concreta

Veículos como entidades mínimas por viagem (identidade, combustível consumido
de estoque real do posto, quebra quando falta) preservando a malha por eventos
e a conservação de dinheiro; depois, auditoria independente dos resultados.
