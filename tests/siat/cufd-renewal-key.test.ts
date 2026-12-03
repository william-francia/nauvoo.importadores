import { describe, expect, it, vi } from "vitest";
import { SiatRepository } from "../../supabase/functions/_shared/siat/repository.ts";
import { SiatEngine } from "../../supabase/functions/_shared/siat/engine.ts";

const cuisId = "11111111-1111-4111-8111-111111111111";
const oldCufdId = "22222222-2222-4222-8222-222222222222";
const config = { ambiente: "PRUEBAS", modalidad: "ELECTRONICA", documento_sector: 1, tipo_factura: 1,
  version_normativa: "SIAT_VIGENTE", codigo_sistema: "SYNTHETIC", nit: "123456789", sucursal_predeterminada_id: "branch",
  punto_venta_predeterminado_id: null };

describe("renovación de CUFD sin bloqueo diario", () => {
  it("usa el CUFD anterior como identidad y conserva el ámbito fiscal", async () => {
    const filters: Array<[string, unknown]> = [];
    const query = { select: () => query, eq: (name: string, value: unknown) => { filters.push([name, value]); return query; },
      is: (name: string, value: unknown) => { filters.push([name, value]); return query; },
      order: () => query, limit: () => query, maybeSingle: async () => ({ data: { id: oldCufdId }, error: null }) };
    const repository = new SiatRepository({ from: () => query } as never);
    expect(await repository.cufdRenewalKey(config, cuisId)).toBe(`renovar_cufd:${cuisId}:${oldCufdId}`);
    expect(filters).toEqual(expect.arrayContaining([["cuis_id", cuisId], ["ambiente", "PRUEBAS"], ["sucursal_id", "branch"], ["punto_venta_id", null]]));
  });
  it("no cierra como noop una tarea con CUFD por vencer", async () => {
    const request = vi.fn().mockRejectedValue(Error("STOP_BEFORE_REMOTE_CALL"));
    const completeJob = vi.fn();
    const repository = { configuration: async () => config, branch: async () => ({ codigo: 0 }), activeCuis: async () => ({ id: cuisId, codigo: "CUIS" }),
      activeCufd: async () => ({ id: oldCufdId, fecha_expiracion: new Date(Date.now() + 5 * 60_000).toISOString() }), completeJob };
    const engine = new SiatEngine(repository as never, { solicitarCufd: request } as never, {}, async () => "");
    await expect(engine.requestCufd({ id: "job", payload: { sinReintentoAutomatico: true } })).rejects.toThrow("STOP_BEFORE_REMOTE_CALL");
    expect(request).toHaveBeenCalledOnce();
    expect(completeJob).not.toHaveBeenCalled();
  });
  it("reutiliza CUFD con más de dos horas de vigencia", async () => {
    const request = vi.fn(); const completeJob = vi.fn();
    const repository = { configuration: async () => config, branch: async () => ({ codigo: 0 }), activeCuis: async () => ({ id: cuisId, codigo: "CUIS" }),
      activeCufd: async () => ({ id: oldCufdId, fecha_expiracion: new Date(Date.now() + 3 * 60 * 60_000).toISOString() }), completeJob };
    const engine = new SiatEngine(repository as never, { solicitarCufd: request } as never, {}, async () => "");
    await engine.requestCufd({ id: "job", payload: {} });
    expect(completeJob).toHaveBeenCalledWith("job");
    expect(request).not.toHaveBeenCalled();
  });
});
